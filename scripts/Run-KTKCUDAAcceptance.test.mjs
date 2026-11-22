import test from "node:test";
import assert from "node:assert/strict";
import { runAcceptanceJob, validateAcceptanceJob, verifyAcceptanceUser } from "./Run-KTKCUDAAcceptance.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const now = 1800000000000;
const job = { schema: 1, action: "cuda_manual_acceptance", attempt: "1".repeat(32), created_at: now - 1000, expires_at: now + 119000 };
function fixture(overrides = {}) {
  const calls = [], reports = [];
  const options = { platform: "win32", localAppData: "C:\\Users\\Owner\\AppData\\Local", programData: "C:\\ProgramData",
    now: () => now, readJob: async () => JSON.stringify(job), verifyUser: async () => calls.push("owner"),
    verifyDirectories: async () => calls.push("directories"), acquireLock: async () => { calls.push("lock"); return async () => calls.push("unlock"); },
    consume: async () => calls.push("consume"), report: async value => reports.push(value),
    run: async ({ approved }) => { assert.equal(approved, true); calls.push("gpu"); return { status: "passed", inference_verified: true,
      backend: "cuda", assets_sha256_verified: 6, cuda_engine: { version: "0.1.63", variant: "cuda13" }, runtime_state: "stopped", manual_cycles: [1, 2].map(cycle => ({ cycle, response: "answer", runtime_state: "stopped" })) }; },
    ...overrides };
  return { options, calls, reports };
}

test("dedicated acceptance task consumes one fresh fixed request before GPU work", async () => {
  const f = fixture();
  assert.equal((await runAcceptanceJob(f.options)).status, "passed");
  assert.deepEqual(f.calls, ["directories", "owner", "lock", "consume", "gpu", "unlock"]);
  assert.equal(f.reports.at(-1).runtime_state, "stopped");
});

test("PowerShell UTF8 owner marker keeps exact limited-user identity checks", async () => {
  const sid = "S-1-5-21-1-2-3-1001", owner = { schema: 1, sid };
  let raw = "\uFEFF" + JSON.stringify(owner);
  if (process.platform === "win32") {
    const dir = await mkdtemp(path.join(tmpdir(), "ktk-owner-bom-"));
    try {
      const file = path.join(dir, "owner.json");
      const ps = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const script = `@{schema=1;sid='${sid}'} | ConvertTo-Json -Compress | Set-Content -LiteralPath '${file.replaceAll("'", "''")}' -Encoding UTF8`;
      await promisify(execFile)(ps, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true });
      raw = await readFile(file, "utf8");
      assert.equal(raw.charCodeAt(0), 0xfeff, "actual Windows PowerShell 5.1 writer must reproduce BOM");
    } finally {
      assert.ok(path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep) && /^ktk-owner-bom-/.test(path.basename(dir)));
      await rm(dir, { recursive: true, force: true });
    }
  }
  const options = { read: async () => raw, invokeCommand: async () => ({ stdout: JSON.stringify({ sid, elevated: false }) }) };
  await verifyAcceptanceUser("C:\\Users\\Owner\\AppData\\Local", options);
  for (const identity of [{ sid, elevated: true }, { sid: "S-1-5-18", elevated: false }, { sid: "S-1-5-21-9-8-7-1002", elevated: false }]) {
    await assert.rejects(verifyAcceptanceUser("C:\\Users\\Owner\\AppData\\Local", { ...options,
      invokeCommand: async () => ({ stdout: JSON.stringify(identity) }) }), /original_limited_user_required/);
  }
  await assert.rejects(verifyAcceptanceUser("C:\\Users\\Owner\\AppData\\Local", { ...options, read: async () => "invalid" }), /owner_marker_invalid/);
});

test("early owner or lock failure produces a bounded receipt without consuming or loading", async () => {
  for (const failed of ["owner", "lock"]) {
    const code = failed === "owner" ? "acceptance_original_limited_user_required" : "acceptance_setup_busy";
    const throws = async () => { throw Object.assign(Error(code), { code }); };
    const f = fixture(failed === "owner" ? { verifyUser: throws } : { acquireLock: throws });
    await assert.rejects(runAcceptanceJob(f.options), new RegExp(code));
    assert.equal(f.reports.at(-1).status, "failed");
    assert.equal(f.reports.at(-1).code, code);
    assert.ok(!f.calls.includes("consume") && !f.calls.includes("gpu"));
  }
});

test("invalid/expired requests, service accounts and consumed jobs never run inference", async () => {
  for (const changed of [{ ...job, expires_at: now }, { ...job, action: "repair" }, { ...job, command: "powershell" }, { ...job, expires_at: now + 600000 }]) {
    assert.throws(() => validateAcceptanceJob(changed, now), /invalid_or_expired/);
  }
  const f = fixture({ localAppData: "C:\\Windows\\ServiceProfiles\\LocalService\\AppData\\Local" });
  await assert.rejects(runAcceptanceJob(f.options), /interactive_windows_user_required/);
  assert.deepEqual(f.calls, []);
  const consumed = fixture({ consume: async () => { throw Object.assign(Error("already"), { code: "acceptance_already_consumed" }); } });
  await assert.rejects(runAcceptanceJob(consumed.options), /already_consumed/);
  assert.ok(!consumed.calls.includes("gpu"));
});

test("unverified or failed stop results cannot become successful receipts", async () => {
  const f = fixture({ run: async () => ({ status: "passed", inference_verified: true, backend: "cuda", runtime_state: "loaded", manual_cycles: [] }) });
  await assert.rejects(runAcceptanceJob(f.options), /result_unverified/);
  assert.equal(f.reports.at(-1).status, "failed");
  assert.equal(f.reports.at(-1).runtime_state, "unknown");
});

test("diagnostic action consumes a fresh request and cannot enter the GPU action", async () => {
  const commands = ["runtime_status", "serve_plan", "components_verify"].map(name => ({ name, ok: true, exit_code: 0, state: "stopped", findings: [], missing_modules: [] }));
  const f = fixture({ readJob: async () => JSON.stringify({ ...job, action: "runtime_diagnostics" }),
    diagnose: async () => ({ diagnostics_only: true, model_started: false, inference_tested: false, commands }) });
  assert.equal((await runAcceptanceJob(f.options)).status, "diagnosed");
  assert.ok(!f.calls.includes("gpu"));
  assert.equal(f.reports.at(-1).status, "diagnosed");
  assert.equal(f.reports.at(-1).diagnostics.model_started, false);
});
