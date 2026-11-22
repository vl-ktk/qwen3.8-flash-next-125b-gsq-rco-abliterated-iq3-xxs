import test from "node:test";
import assert from "node:assert/strict";
import { runAcceptanceJob, validateAcceptanceJob } from "./Run-KTKCUDAAcceptance.mjs";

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
  assert.deepEqual(f.calls, ["owner", "directories", "lock", "consume", "gpu", "unlock"]);
  assert.equal(f.reports.at(-1).runtime_state, "stopped");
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
