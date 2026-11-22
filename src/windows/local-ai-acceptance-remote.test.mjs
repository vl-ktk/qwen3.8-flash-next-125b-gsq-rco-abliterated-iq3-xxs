import test from "node:test";
import assert from "node:assert/strict";
import { createAcceptanceController, inspectKtkAcceptanceTask, validateAcceptanceConfirmation, runtimeEvidencePowerShell, normalizeRuntimeEvidence } from "./local-ai-acceptance-remote.mjs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createWindowsToolRegistry } from "./windows-tools.mjs";

const id = "a".repeat(32), attempt = "b".repeat(32);
const confirmation = { plan_id: id, confirmation: "CONFIRM KTK CUDA ACCEPTANCE " + id };
const ready = { task_trusted: true, task_state: "Ready", status: "not_reported" };

test("acceptance is separate from preparation, requires fresh exact approval and cannot replay", async () => {
  let time = 1800000000000, queue = [], index = 0;
  const controller = createAcceptanceController({ now: () => time, newId: () => index++ ? attempt : id,
    inspectPreparation: async () => ({ user_task_trusted: true, installation_status: "completed", job_status: "not_running" }),
    inspect: async () => ready, queue: async job => queue.push(job) });
  await controller.status();
  assert.equal((await controller.preview()).starts_model, true);
  assert.equal(queue.length, 0);
  assert.equal((await controller.run(confirmation)).completion_verified, false);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].action, "cuda_manual_acceptance");
  assert.equal(queue[0].expires_at - queue[0].created_at, 120000);
  await assert.rejects(controller.run(confirmation), /expired_or_mismatch/);
  assert.throws(() => validateAcceptanceConfirmation({ ...confirmation, prompt: "anything" }), /confirmation_required/);
  const expired = createAcceptanceController({ now: () => time, newId: () => id,
    inspectPreparation: async () => ({ user_task_trusted: true, installation_status: "completed", job_status: "not_running" }), inspect: async () => ready,
    queue: async () => { throw Error("must not queue"); } });
  await expired.preview();time += 300001;
  await assert.rejects(expired.run(confirmation), /expired_or_mismatch/);
});

test("missing preparation, running installer or non-ready acceptance blocks GPU request", async () => {
  for (const installation_status of ["failed", "running", "unknown"]) {
    const c = createAcceptanceController({ inspectPreparation: async () => ({ user_task_trusted: true, installation_status }), inspect: async () => ready });
    await assert.rejects(c.preview(), /preparation_not_complete/);
  }
  const c = createAcceptanceController({ inspectPreparation: async () => ({ user_task_trusted: true, installation_status: "completed" }),
    inspect: async () => ({ ...ready, task_state: "Running" }) });
  await assert.rejects(c.preview(), /task_not_ready/);
});

test("bounded acceptance reports require both real-answer cycles and stopped CUDA result", async () => {
  const report = { schema: 1, source: "KTK_user_cuda_acceptance", attempt, at: "2026-11-22T15:00:00.000Z",
    status: "passed", phase: "verified_and_stopped", inference_verified: true, backend: "cuda", cuda_engine: { version: "0.1.63", variant: "cuda13" }, runtime_state: "stopped", assets_sha256_verified: 6,
    manual_cycles: [1, 2].map(cycle => ({ cycle, response: "answer", runtime_state: "stopped" })) };
  let script;
  const inspect = report => inspectKtkAcceptanceTask({ invokeCommand: async (_exe, args) => {
    script = args.at(-1);return { stdout: JSON.stringify({ ...ready, report }) };
  } });
  const good = await inspect(report);
  assert.equal(good.inference_verified, true);
  assert.equal(good.independent_verification, false);
  assert.equal(good.runtime_state_at_report, "stopped");
  for (const bad of [{ ...report, backend: "cpu" }, { ...report, assets_sha256_verified: 5 }, { ...report, runtime_state: "loaded" },
    { ...report, manual_cycles: [] }, { ...report, manual_cycles: [{ cycle: 1, response: "" }, report.manual_cycles[1]] }]) {
    assert.equal((await inspect(bad)).status, "unknown");
  }
  assert.match(script, /KTKQwenCUDAAcceptance/);
  assert.match(script, /KTK\\Updater\\public\\cuda-acceptance-job\.json/);
  assert.doesNotMatch(script, /\b(?:Start-ScheduledTask|Stop-Process|Start-Process|Remove-Item|Set-Item)\b/i);
  assert.equal((await inspectKtkAcceptanceTask({ invokeCommand: async () => { throw Error("private token"); } })).status, "unknown");
});

test("MCP exposes only fixed acceptance plans and confirmations with updater authorization", async () => {
  const calls = [];
  const registry = createWindowsToolRegistry({ updaterKey: "key", updater: async (...args) => { calls.push(args); return {}; } });
  assert.ok(registry.has("local_ai_acceptance_run"));
  await registry.call("local_ai_acceptance_prepare", {});
  await registry.call("local_ai_acceptance_run", confirmation);
  await registry.call("local_ai_acceptance_status", {});
  assert.deepEqual(calls.map(c => c[0]), ["acceptance_preview", "acceptance_run", "acceptance_status"]);
  await assert.rejects(registry.call("local_ai_acceptance_prepare", { autoload: true }), /invalid_arguments/);
  await assert.rejects(registry.call("local_ai_acceptance_run", { ...confirmation, command: "anything" }), /confirmation_required/);
  assert.equal(createWindowsToolRegistry().has("local_ai_acceptance_run"), false);
});

test("a reportless task exposes only bounded scheduler failure evidence", async () => {
  const inspect = info => inspectKtkAcceptanceTask({ invokeCommand: async () => ({ stdout: JSON.stringify({ ...ready, ...info, report: null }) }) });
  const result = await inspect({ task_last_result: 1, task_last_run_utc: "2026-11-22T15:40:00.0000000Z" });
  assert.equal(result.status, "not_reported");
  assert.equal(result.task_last_result, 1);
  assert.equal(result.task_last_run_utc, "2026-11-22T15:40:00.0000000Z");
  const invalid = await inspect({ task_last_result: "private text", task_last_run_utc: "private text" });
  assert.equal(invalid.task_last_result, null);
  assert.equal(invalid.task_last_run_utc, null);
});

test("runtime evidence rejects arbitrary log text and cannot attest a stopped GPU", () => {
  const value = normalizeRuntimeEvidence({ state: "observed", state_record: "absent", host_log: "observed", host_log_bytes: 12,
    host_log_at: "2026-11-22T15:53:11Z", findings: ["strata_module_missing", "secret_token", "strata_module_missing"], port_listening: false,
    raw_log: "private", runtime_stopped_verified: true });
  assert.deepEqual(value.findings, ["strata_module_missing"]);
  assert.equal(value.runtime_stopped_verified, false);
  assert.ok(!JSON.stringify(value).includes("secret_token") && !JSON.stringify(value).includes("private"));
  assert.doesNotMatch(runtimeEvidencePowerShell, /\b(?:Start-Process|Stop-Process|Start-ScheduledTask|Remove-Item|Invoke-WebRequest|Set-Item)\b/i);
});

test("native PowerShell reads only fixed bounded log signatures and state-file metadata", { skip: process.platform !== "win32" }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ktk-runtime-evidence-"));
  try {
    const runtime = path.join(dir, "Strata", "runtime");await mkdir(runtime, { recursive: true });
    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.json"), "SECRET_STATE_MUST_NOT_BE_READ_OR_RETURNED");
    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.host.log"), "PRIVATE_API_KEY_DO_NOT_EXPOSE\nModuleNotFoundError: No module named 'strata_control.runtime'\n");
    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "PRIVATE_PROMPT_DO_NOT_EXPOSE\nDLL load failed (0xC0000135)\n");
    const script = runtimeEvidencePowerShell + "\nRead-KTKRuntimeEvidence '" + dir.replaceAll("'", "''") + "' | ConvertTo-Json -Depth 5 -Compress";
    const ps = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const result = await promisify(execFile)(ps, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true });
    const raw = JSON.parse(result.stdout.trim());
    assert.equal(raw.state, "observed");assert.equal(raw.state_record, "present", "state credentials must never be parsed");
    assert.ok(raw.findings.includes("strata_module_missing"));
    assert.ok(raw.findings.includes("windows_dll_missing"));assert.equal(raw.server_log, "observed");
    assert.ok(!result.stdout.includes("PRIVATE_API_KEY") && !result.stdout.includes("SECRET_STATE") && !result.stdout.includes("PRIVATE_PROMPT"));
    const safe = normalizeRuntimeEvidence(raw);assert.equal(safe.runtime_stopped_verified, false);
  } finally {
    assert.ok(path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep) && /^ktk-runtime-evidence-/.test(path.basename(dir)));
    await rm(dir, { recursive: true, force: true });
  }
});
