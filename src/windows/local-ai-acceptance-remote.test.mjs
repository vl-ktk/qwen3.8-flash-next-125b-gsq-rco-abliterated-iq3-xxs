import test from "node:test";
import assert from "node:assert/strict";
import { createAcceptanceController, inspectKtkAcceptanceTask, validateAcceptanceConfirmation, runtimeEvidencePowerShell, normalizeRuntimeEvidence, readOriginalUserRuntimeDiagnostics, invokeDiagnosticProcess, nativeEvidencePowerShell } from "./local-ai-acceptance-remote.mjs";
import { mkdtemp, mkdir, writeFile, rm, rename, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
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
  assert.match(script, /\$inspectStage='report_metadata'/);
  assert.match(script, /\$inspectStage='job_receipt'/);
  assert.match(script, /\$runtimeDiag=Read-KTKRuntimeEvidence/);
  assert.match(script, /\$item\.Length -gt 16384/);
  assert.match(script, /KTK\\Updater\\public\\cuda-acceptance-job\.json/);
  assert.doesNotMatch(script, /\b(?:Start-ScheduledTask|Stop-Process|Start-Process|Remove-Item|Set-Item)\b/i);
  assert.equal((await inspectKtkAcceptanceTask({ invokeCommand: async () => { throw Error("private token"); } })).status, "unknown");
});

test("unknown acceptance status distinguishes fixed inspection stages without leaking exception text", async () => {
  const cases = [
    [{ task_trusted: false, task_state: "unknown", inspect_failure: "report_metadata" }, "report_metadata"],
    [{ task_trusted: false, task_state: "unknown", inspect_failure: "job_receipt" }, "job_receipt"],
    [{ task_trusted: false, task_state: "unknown", inspect_failure: "PRIVATE_PATH" }, "probe_unavailable"],
  ];
  for (const [response, expected] of cases) {
    const status = await inspectKtkAcceptanceTask({ invokeCommand: async () => ({ stdout: JSON.stringify(response) }) });
    assert.equal(status.inspect_failure, expected);
    assert.equal(status.status, "unknown");
    assert.equal(status.independent_verification, false);
    assert.ok(!JSON.stringify(status).includes("PRIVATE_PATH"));
  }
  for (const [error, expected] of [[Object.assign(Error("PRIVATE_KEY"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }), "probe_output_limit"],
    [Object.assign(Error("PRIVATE_PATH"), { killed: true }), "probe_timeout"], [Error("PRIVATE_SECRET"), "probe_execution_failed"]]) {
    const status = await inspectKtkAcceptanceTask({ invokeCommand: async () => { throw error; } });
    assert.equal(status.inspect_failure, expected);
    assert.ok(!JSON.stringify(status).includes("PRIVATE"));
  }
});

test("PowerShell inspector output parsing is bounded and failure reasons never expose private content", async () => {
  const result = await inspectKtkAcceptanceTask({ invokeCommand: async () => ({ stdout: "PRIVATE_KEY_NOT_A_JSON" }) });
  assert.equal(result.inspect_failure, "probe_json_invalid");
  assert.ok(!JSON.stringify(result).includes("PRIVATE"));
  const bom = await inspectKtkAcceptanceTask({ invokeCommand: async () => ({ stdout: "\uFEFF" + JSON.stringify(ready) + "\n" }) });
  assert.equal(bom.task_trusted, true);
});

test("acceptance reader decodes strictly canonical UTF-8 reports without leaking private stdout", async () => {
  const report = { schema: 1, source: "KTK_user_cuda_acceptance", attempt, at: "2026-11-23T17:27:10Z",
    status: "passed", action: "cuda_acceptance", phase: "verified_and_stopped", inference_verified: true,
    backend: "cuda", runtime_state: "stopped", assets_sha256_verified: 6,
    cuda_engine: { version: "0.1.63", variant: "cuda13" },
    manual_cycles: [{ cycle: 1, response: "42", runtime_state: "stopped" },
      { cycle: 2, response: "Париж", runtime_state: "stopped" }] };
  const data = JSON.stringify({ ...ready, report });
  const encoded = Buffer.from(data, "utf8").toString("base64");
  const result = await inspectKtkAcceptanceTask({ invokeCommand: async (_exe, args) => {
    assert.match(args.at(-1), /Get-Content -LiteralPath \$file -Raw -Encoding UTF8/);
    return { stdout: encoded + "\n" };
  } });
  assert.equal(result.status, "passed");
  assert.equal(result.manual_cycles[1].response, "Париж");
  for (const text of ["PRIVATE_TEXT\n" + encoded, encoded.slice(0, -2) + "##"]) {
    const fail = await inspectKtkAcceptanceTask({ invokeCommand: async () => ({ stdout: text }) });
    assert.equal(fail.status, "unknown");
    assert.equal(fail.inspect_failure, "probe_json_invalid");
    assert.ok(!JSON.stringify(fail).includes("PRIVATE"));
  }
});

test("Windows acceptance inspector PowerShell command syntax and read-only task probe", { skip: process.platform !== "win32" }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "ktk-acceptance-ps-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let script;
  await inspectKtkAcceptanceTask({ invokeCommand: async (_exe, args) => {
    script = args.at(-1);
    return { stdout: JSON.stringify(ready) };
  } });
  const file = path.join(dir, "inspect.ps1");
  await writeFile(file, script, "utf8");
  const ps = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const safe = file.replaceAll("'", "''");
  const cmd = "$tokens=$null;$errs=$null;[System.Management.Automation.Language.Parser]::ParseFile('" + safe +
    "',[ref]$tokens,[ref]$errs)|Out-Null;if(@($errs).Count -gt 0){exit 4};'PARSE_OK'";
  const parsed = await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", cmd], { windowsHide: true, timeout: 15000, maxBuffer: 4096 });
  assert.match(parsed.stdout, /PARSE_OK/);
  const live = await inspectKtkAcceptanceTask({ invokeCommand: invokeDiagnosticProcess });
  assert.equal(live.task_trusted, false);
  assert.equal(live.inspect_failure, "scheduler_lookup");
});

test("MCP exposes only fixed acceptance plans and confirmations with updater authorization", async () => {
  const calls = [];
  const registry = createWindowsToolRegistry({ updaterKey: "key", updater: async (...args) => { calls.push(args); return {}; } });
  assert.ok(registry.has("local_ai_acceptance_run"));
  await registry.call("local_ai_acceptance_prepare", {});
  await registry.call("local_ai_acceptance_run", confirmation);
  await registry.call("local_ai_acceptance_status", {});
  await registry.call("local_ai_runtime_diagnostics", {});
  assert.deepEqual(calls.map(c => c[0]), ["acceptance_preview", "acceptance_run", "acceptance_status", "runtime_diagnostics"]);
  await assert.rejects(registry.call("local_ai_runtime_diagnostics", { command: "runtime start" }), /invalid_arguments/);
  await assert.rejects(registry.call("local_ai_acceptance_prepare", { autoload: true }), /invalid_arguments/);
  await assert.rejects(registry.call("local_ai_acceptance_run", { ...confirmation, command: "anything" }), /confirmation_required/);
  assert.equal(createWindowsToolRegistry().has("local_ai_acceptance_run"), false);
});

test("original-user diagnostics allow only status, serve plan and component verification", async () => {
  const calls = [];
  const result = await readOriginalUserRuntimeDiagnostics({ localAppData: "C:\\Users\\Owner\\AppData\\Local",
    prepare: async () => ({ python: "C:\\fixed\\python.exe", entry: "C:\\fixed\\strata.py", strataRoot: "C:\\fixed" }),
    invokeCommand: async (_exe, args) => {
      calls.push(args);
      if (args[0] === "-NoProfile") return { stdout: JSON.stringify({ state: "observed", findings: ["python_import_failed"] }) };
      if (args[1] === "serve") throw Object.assign(Error("private"), { code: 5, stdout: JSON.stringify({ schema_version: 1, ok: false,
        error: { code: 5, message: "No module named 'numpy'; PRIVATE_KEY_NEVER_RETURN" } }) });
      return { stdout: JSON.stringify({ schema_version: 1, ok: true, state: "stopped" }) };
    } });
  assert.deepEqual(calls.slice(0, 3).map(args => args.slice(1)), [
    ["runtime", "status", "--profile", "ktk-sc117-iq3xxs", "--output", "json"],
    ["serve", "--profile", "ktk-sc117-iq3xxs", "--plan", "--output", "json"],
    ["components", "verify", "--profile", "ktk-sc117-iq3xxs", "--output", "json"]]);
  assert.equal(result.model_started, false);assert.equal(result.inference_tested, false);
  assert.equal(result.runtime_stopped_observed, true);
  assert.equal(result.commands[1].ok, false);assert.deepEqual(result.commands[1].missing_modules, ["numpy"]);
  assert.ok(!JSON.stringify(result).includes("PRIVATE_KEY"));
});

test("component integrity finding requires explicit failure, not a successful integrity report", async () => {
  const run = failure => readOriginalUserRuntimeDiagnostics({ localAppData: "C:\\Users\\Owner\\AppData\\Local",
    prepare: async () => ({ python: "C:\\fixed\\python.exe", entry: "C:\\fixed\\strata.py", strataRoot: "C:\\fixed" }),
    invokeCommand: async (_exe, args) => {
      if (args[0] === "-NoProfile") return { stdout: JSON.stringify({ state: "absent" }) };
      if (args[1] === "components") {
        if (failure) throw Object.assign(new Error("PRIVATE_EXCLUDED"), { code: 3,
          stdout: JSON.stringify({ schema_version: 1, ok: false, error: { message: "integrity verification failed PRIVATE_EXCLUDED" } }) });
        return { stdout: JSON.stringify({ schema_version: 1, ok: true, message: "integrity verification completed successfully" }) };
      }
      return { stdout: JSON.stringify({ schema_version: 1, ok: true, state: "stopped" }) };
    } });
  const good = await run(false);
  assert.equal(good.commands[2].ok, true);
  assert.deepEqual(good.commands[2].findings, []);
  const bad = await run(true);
  assert.equal(bad.commands[2].ok, false);
  assert.deepEqual(bad.commands[2].findings, ["component_integrity_failed"]);
  assert.ok(!JSON.stringify(bad).includes("PRIVATE_EXCLUDED"));
});

test("diagnostic dispatch queues a no-inference action without manufacturing CUDA approval", async () => {
  const jobs = [];
  const controller = createAcceptanceController({ newId: () => attempt,
    inspectPreparation: async () => ({ user_task_trusted: true, installation_status: "failed", job_status: "not_running",
      code: "local_ai_job_invalid_or_expired" }),
    inspect: async () => ready, queue: async job => jobs.push(job) });
  const result = await controller.diagnose();
  assert.equal(result.starts_model, false);assert.equal(jobs[0].action, "runtime_diagnostics");
  await assert.rejects(controller.preview(), /preparation_not_complete/);
  await assert.rejects(controller.run(confirmation), /expired_or_mismatch/);
});

test("diagnostic dispatch still requires trusted idle tasks", async () => {
  const stopped = { user_task_trusted: true, installation_status: "failed", job_status: "not_running" };
  for (const [preparation, task, error] of [
    [{ ...stopped, user_task_trusted: false }, ready, /preparation_not_complete/],
    [{ ...stopped, job_status: "running" }, ready, /preparation_not_complete/],
    [stopped, { ...ready, task_state: "Running" }, /task_not_ready/],
  ]) {
    const controller = createAcceptanceController({ inspectPreparation: async () => preparation,
      inspect: async () => task, queue: async () => assert.fail("must not queue diagnostics") });
    await assert.rejects(controller.diagnose(), error);
  }
});

test("a diagnosed report is never accepted as CUDA generation evidence", async () => {
  const diagnostics = { diagnostics_only: true, model_started: false, inference_tested: false,
    commands: ["runtime_status", "serve_plan", "components_verify"].map(name => ({ name, ok: true, exit_code: 0, state: "stopped" })) };
  const report = { schema: 1, source: "KTK_user_cuda_acceptance", action: "runtime_diagnostics", attempt,
    at: "2026-11-22T16:20:00Z", status: "diagnosed", phase: "original_user_runtime_diagnostics", diagnostics };
  const inspect = value => inspectKtkAcceptanceTask({ invokeCommand: async () => ({ stdout: JSON.stringify({ ...ready, job_action: "runtime_diagnostics", report: value }) }) });
  const result = await inspect(report);
  assert.equal(result.status, "diagnosed");assert.equal(result.inference_verified, false);
  assert.equal(result.diagnostics.runtime_stopped_observed, true);
  assert.equal((await inspect({ ...report, status: "passed", inference_verified: true })).status, "unknown");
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
    host_python_exception: "system_exit", server_python_exception: "PRIVATE_CUSTOM_EXCEPTION", raw_log: "private", runtime_stopped_verified: true });
  assert.deepEqual(value.findings, ["strata_module_missing"]);
  assert.equal(value.host_python_exception, "system_exit");
  assert.equal(value.server_python_exception, "unknown");
  assert.equal(normalizeRuntimeEvidence({ server_python_exception: "strata_engine_starting" }).server_python_exception, "strata_engine_starting");
  assert.equal(normalizeRuntimeEvidence({ server_python_exception: "strata_profile_error" }).server_python_exception, "strata_profile_error");
  assert.equal(value.runtime_stopped_verified, false);
  assert.ok(!JSON.stringify(value).includes("secret_token") && !JSON.stringify(value).includes("private") &&
    !JSON.stringify(value).includes("PRIVATE_CUSTOM_EXCEPTION"));
  assert.doesNotMatch(runtimeEvidencePowerShell, /\b(?:Start-Process|Stop-Process|Start-ScheduledTask|Remove-Item|Invoke-WebRequest|Set-Item)\b/i);
});

test("native PowerShell reads only fixed bounded log signatures and state-file metadata", { skip: process.platform !== "win32" }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ktk-runtime-evidence-"));
  try {
    const runtime = path.join(dir, "Strata", "runtime");await mkdir(runtime, { recursive: true });
    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.json"), "SECRET_STATE_MUST_NOT_BE_READ_OR_RETURNED");
    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.host.log"), "PRIVATE_API_KEY_DO_NOT_EXPOSE\nModuleNotFoundError: No module named 'strata_control.runtime'\n");
    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "PRIVATE_PROMPT_DO_NOT_EXPOSE\nDLL load failed (0xC0000135)\nTraceback (most recent call last):\nTypeError: PRIVATE_EXCEPTION_TEXT\n");
    const script = runtimeEvidencePowerShell + "\n\nRead-KTKRuntimeEvidence '" + dir.replaceAll("'", "''") + "' | ConvertTo-Json -Depth 5 -Compress";
    const ps = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const result = await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 });
    const raw = JSON.parse(result.stdout.trim());
    assert.equal(raw.state, "observed");assert.equal(raw.state_record, "present", "state credentials must never be parsed");
    assert.ok(raw.findings.includes("strata_module_missing"));
    assert.ok(raw.findings.includes("windows_dll_missing"));assert.equal(raw.server_log, "observed");
    assert.ok(raw.findings.includes("python_type_error"));
    assert.ok(raw.findings.includes("python_traceback"));
    assert.equal(raw.host_python_exception, "none");
    assert.equal(raw.server_python_exception, "type_error");
    assert.ok(!result.stdout.includes("PRIVATE_API_KEY") && !result.stdout.includes("SECRET_STATE") && !result.stdout.includes("PRIVATE_PROMPT") && !result.stdout.includes("PRIVATE_EXCEPTION_TEXT"));
    const safe = normalizeRuntimeEvidence(raw);assert.equal(safe.runtime_stopped_verified, false);
    assert.equal(safe.server_python_exception, "type_error");

    // CPython stderr on Windows writes CRLF even though the same source
    // writes LF on Linux. The last exception must survive both encodings.
    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "Traceback (most recent call last):\r\n  File \"C:\\Users\\PRIVATE_OWNER\\terminal\\serve\\server.py\", line 123, in main\r\nRuntimeError: PRIVATE_CRLF_MESSAGE\r\n");
    const windowsLines = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
    assert.equal(windowsLines.server_python_exception, "runtime_error");
    assert.equal(windowsLines.server_python_frame, "strata_server");
    assert.equal(windowsLines.server_python_line, 123);
    assert.doesNotMatch(JSON.stringify(windowsLines), /PRIVATE_|RuntimeError/);

    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "PRIVATE_SERVER_SECRET\nTraceback (most recent call last):\nTypeError: OLDER_ERROR\nDuring handling of the above exception, another exception occurred:\nTraceback (most recent call last):\n  File \"PRIVATE_USER_PATH\", line 1\nsubprocess.CalledProcessError: PRIVATE_COMMAND\n");
    const chained = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
    assert.equal(chained.server_python_exception, "called_process_error");
    assert.ok(!JSON.stringify(chained).includes("PRIVATE_") && !JSON.stringify(chained).includes("OLDER_ERROR"));

    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "Traceback (most recent call last):\nPrivateVendorError: PRIVATE_EXPLANATION\n");
    const unknown = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
    assert.equal(unknown.server_python_exception, "unclassified");
    assert.ok(!JSON.stringify(unknown).includes("PrivateVendorError") && !JSON.stringify(unknown).includes("PRIVATE_EXPLANATION"));

    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "Traceback (most recent call last):\nAssertionError\n");
    const noMessage = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
    assert.equal(noMessage.server_python_exception, "assertion_error");

    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "Traceback (most recent call last):\n  File \"PRIVATE_USER_PATH\", line 1\nstrata_control.runtime.EngineStarting: PRIVATE_ENGINE_MESSAGE\n");
    const strata = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
    assert.equal(strata.server_python_exception, "strata_engine_starting");
    assert.doesNotMatch(JSON.stringify(strata), /PRIVATE_|EngineStarting/);

    for (const token of ['0xC0000142', '-1073741502', '3221225794', '1']) {
      await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), 'Traceback (most recent call last):\r\n  File "C:\\Users\\PRIVATE_OWNER\\serve\\server.py", line 924\r\nserve.server_parts.engines.EngineDied: PRIVATE_MESSAGE\r\nthe engine process ended: exit code ' + token + ': PRIVATE_DETAIL\r\n  strata generate: PRIVATE_PATH is a native (IQ) pack: it needs --native SHARD1, --spec T (T >= 2) and --prefill CHUNK\r\n');
      const rawExit = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
      assert.equal(rawExit.server_python_exception, "engine_died");
      assert.ok(rawExit.findings.includes("native_iq_window_required"));
      assert.equal(rawExit.server_engine_exit_code, token === '1' ? 1 : 0xc0000142);
      assert.equal(rawExit.server_python_frame, "strata_server");
      assert.doesNotMatch(JSON.stringify(rawExit), /PRIVATE_|EngineDied/);
    }

    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "Exception Group Traceback (most recent call last):\n  | Traceback (most recent call last):\n  | ProfileError: PRIVATE_PROFILE_MESSAGE\n");
    const grouped = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
    assert.equal(grouped.server_python_exception, "strata_profile_error");
    assert.doesNotMatch(JSON.stringify(grouped), /PRIVATE_|ProfileError/);

    await writeFile(path.join(runtime, "ktk-sc117-iq3xxs.server.log"), "Traceback (most recent call last):\nTypeError: OLDER_MESSAGE\nPrivateVendorError: PRIVATE_LATEST_MESSAGE\n");
    const chainedUnknown = JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"], { input: script + "\n\n", windowsHide: true, timeout: 10000, maxBuffer: 8192 })).stdout.trim());
    assert.equal(chainedUnknown.server_python_exception, "unclassified");
    assert.doesNotMatch(JSON.stringify(chainedUnknown), /PRIVATE_|OLDER_MESSAGE/);
  } finally {
    assert.ok(path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep) && /^ktk-runtime-evidence-/.test(path.basename(dir)));
    await rm(dir, { recursive: true, force: true });
  }
});

test("diagnostic stdin is bounded and preserves process exit evidence", async () => {
  await assert.rejects(invokeDiagnosticProcess(process.execPath, [], { input: "x".repeat(131073) }), /diagnostic_input_invalid/);
  await assert.rejects(invokeDiagnosticProcess(process.execPath, ["-e", "process.stdin.resume();process.stdin.on('end',()=>{process.stderr.write('fixture');process.exitCode=7})"],
    { input: "fixed", timeout: 5000, maxBuffer: 100 }), error => error.code === 7 && error.stderr === "fixture");
  for (const code of [-1, 4294967296, "private"]) assert.equal(normalizeRuntimeEvidence({ server_engine_exit_code: code }).server_engine_exit_code, null);
});

test("native engine evidence reads the latest fixed owned log, returns only public enums and typed tuning", { skip: process.platform !== "win32" }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "ktk-native-evidence-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runtime = path.join(dir, "ktk-runtime");await mkdir(runtime);
  const file = path.join(runtime, "strata.log");
  const ps = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = nativeEvidencePowerShell + "\n\nRead-KTKNativeEvidence '" + dir.replaceAll("'", "''") + "' | ConvertTo-Json -Depth 5 -Compress\n\n";
  const run = async () => JSON.parse((await invokeDiagnosticProcess(ps, ["-NoProfile", "-NonInteractive", "-Command", "-"],
    { input: script, timeout: 10000, windowsHide: true, maxBuffer: 8192 })).stdout.trim());
  const launch = '[strata] 2026-11-22 21:24:20 engine started: PRIVATE_PATH --serve --spec 2 --prefill 256\r\n';
  await writeFile(file, '[strata] 2026-11-22 15:53:11 engine started: PRIVATE_OLD\r\nstrata serve: needs --spec T and --prefill CHUNK\r\n' + launch + 'unknown argument: --resident-budget-gib\r\nPRIVATE_API_KEY PRIVATE_PROMPT\r\n');
  let result = await run();
  assert.equal(result.state, "observed");assert.equal(result.launch_observed, true);
  assert.equal(result.spec, 2);assert.equal(result.prefill, 256);
  assert.equal(result.unknown_argument, "--resident-budget-gib");
  assert.deepEqual(result.findings, ["arguments_rejected"]);
  assert.deepEqual(result.argument_mentions, ["--resident-budget-gib"]);
  assert.ok(result.error_markers.includes("unknown"));
  assert.equal(result.error_markers.includes("spec"), false, "launch args must not masquerade as an error");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|engine started|unknown argument/);
  await writeFile(file, launch + 'strata serve: needs --spec T and --prefill CHUNK\r\nunknown argument: --private-secret-token\r\n');
  result = await run();assert.equal(result.unknown_argument, "unclassified");
  assert.ok(result.findings.includes("serve_window_required"));
  assert.doesNotMatch(JSON.stringify(result), /private-secret/);
  await writeFile(file, launch + "strata generate: invalid parameter --expert-cache PRIVATE_VALUE --private-secret-token\r\n");
  const prefixed = await run();
  assert.equal(prefixed.unknown_argument, "--expert-cache");
  assert.deepEqual(prefixed.argument_mentions, ["--expert-cache"]);
  assert.ok(prefixed.error_markers.includes("invalid"));
  assert.doesNotMatch(JSON.stringify(prefixed), /PRIVATE_VALUE|private-secret/);
  const safe = normalizeRuntimeEvidence({ native_engine: { ...result, raw: "PRIVATE", unknown_argument: "--private-secret-token", spec: "PRIVATE", prefill: -1, findings: ["PRIVATE", "serve_window_required"] } }).native_engine;
  assert.equal(safe.unknown_argument, "unknown");assert.equal(safe.spec, null);assert.equal(safe.prefill, null);
  assert.deepEqual(safe.findings, ["serve_window_required"]);assert.doesNotMatch(JSON.stringify(safe), /PRIVATE|private-secret/);
  await writeFile(file, launch + "strata generate: --resident-cpu-experts requires --mmap-experts and a static --expert-profile\r\n");
  assert.ok((await run()).findings.includes("resident_profile_required"));
  await rename(runtime, path.join(dir, "saved-runtime"));
  await symlink(path.join(dir, "saved-runtime"), runtime, "junction");
  assert.equal((await run()).state, "unavailable", "never follow a redirected native-log directory");
  assert.doesNotMatch(nativeEvidencePowerShell, /\b(?:Start-Process|Stop-Process|Start-ScheduledTask|Remove-Item|Invoke-WebRequest|Set-Item)\b/i);
});
