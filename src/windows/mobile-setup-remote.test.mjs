import test from "node:test";
import assert from "node:assert/strict";
import { createMobileSetupController, normalizeMobileSetupEvidence, validateMobileSetupPreview,
  validateMobileSetupConfirmation, validateQueuedMobileSetupJob } from "./mobile-setup-remote.mjs";
const now = 1800000000000, planId = "a".repeat(32), attempt = "b".repeat(32);
const ready = { task_trusted: true, task_state: "Ready", job: null, report: null };
const job = { schema: 1, action: "provision_key", attempt, created_at: now - 1000, expires_at: now + 119000 };
const receipt = { schema: 1, source: "KTK_user_mobile_setup", attempt, action: "provision_key",
  at: new Date(now).toISOString(), status: "completed", key_state: "verified",
  listener_state: "not_checked", model_started: false, inference_tested: false, key_sync: "not_checked" };
const confirm = { plan_id: planId, confirmation: "CONFIRM KTK MOBILE SETUP " + planId };
function fixture(overrides = {}) {
  let t = now, state = ready, next = 0;
  const jobs = [];
  const controller = createMobileSetupController({ now: () => t,
    newId: () => next++ === 0 ? planId : attempt, inspect: async () => state,
    queue: async j => { jobs.push(j); return { status: "queued" }; }, ...overrides });
  return { controller, jobs, advance: ms => { t += ms; }, state: s => { state = s; } };
}
test("only exact operations, fresh jobs and exact confirmation accepted", () => {
  for (const operation of ["inspect_key", "provision_key", "start_listener"])
    assert.deepEqual(validateMobileSetupPreview({ operation }), { operation });
  for (const args of [{ operation: "sync_key" }, { operation: "provision_key", path: "C:/Users" },
    { operation: "start_listener", command: "whoami" }, { operation: "inspect_key", token: "secret" }])
    assert.throws(() => validateMobileSetupPreview(args), /invalid_operation/);
  assert.deepEqual(validateMobileSetupConfirmation(confirm), confirm);
  for (const args of [{ ...confirm, action: "start_listener" }, { ...confirm, confirmation: "yes" },
    { ...confirm, plan_id: [planId] }, { ...confirm, secret: "private" }])
    assert.throws(() => validateMobileSetupConfirmation(args), /confirmation_required/);
  assert.deepEqual(validateQueuedMobileSetupJob(job, now), job);
  for (const j of [{ ...job, token: "secret" }, { ...job, expires_at: now },
    { ...job, attempt: [attempt] }, { ...job, created_at: now + 1 }, { ...job, expires_at: now + 300000 }])
    assert.throws(() => validateQueuedMobileSetupJob(j, now), /invalid_or_expired/);
});
test("preview queues nothing and exact owner plan maps to one fixed job", async () => {
  const f = fixture(), c = f.controller;
  const p = await c.preview({ operation: "provision_key" });
  assert.equal(p.plan_id, planId);
  assert.equal(p.creates_key_if_absent, true);
  assert.equal(p.starts_model, false);
  assert.equal(p.changes_cloudflare, false);
  assert.equal(f.jobs.length, 0);
  assert.equal((await c.run(confirm)).completion_verified, false);
  assert.deepEqual(f.jobs, [{ schema: 1, action: "provision_key", attempt, created_at: now, expires_at: now + 120000 }]);
  await assert.rejects(c.run(confirm), /expired_or_mismatch/);
  assert.equal(f.jobs.length, 1);
});
test("stale plans, changed task or unknown request evidence never queue", async () => {
  for (const changed of [{ ...ready, task_state: "Running" }, { ...ready, task_trusted: false },
    { task_trusted: true, task_state: "Ready" }, { ...ready, job }]) {
    const f = fixture();
    await f.controller.preview({ operation: "inspect_key" });
    f.state(changed);
    await assert.rejects(f.controller.run(confirm), /untrusted_or_busy/);
    await assert.rejects(f.controller.run(confirm), /expired_or_mismatch/);
    assert.equal(f.jobs.length, 0);
  }
  const f = fixture();
  await f.controller.preview({ operation: "start_listener" });
  f.advance(300000);
  await assert.rejects(f.controller.run(confirm), /expired_or_mismatch/);
  assert.equal(f.jobs.length, 0);
});
test("serialized dispatch and failed queue consume approval", async () => {
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const entry = new Promise(resolve => { entered = resolve; });
  const f = fixture({ queue: async () => { entered(); await gate; throw Error("not queued"); } });
  await f.controller.preview({ operation: "provision_key" });
  const running = f.controller.run(confirm);
  await entry;
  await assert.rejects(f.controller.run(confirm), /mobile_setup_busy/);
  await assert.rejects(f.controller.preview({ operation: "start_listener" }), /mobile_setup_busy/);
  release();
  await assert.rejects(running, /not queued/);
  await assert.rejects(f.controller.run(confirm), /expired_or_mismatch/);
  assert.equal(f.controller.isBusy(), false);
});
test("correlate original-user receipt without leaking raw fields or claiming listener identity", () => {
  const s = normalizeMobileSetupEvidence({ ...ready, job, report: { ...receipt, private_key: "SECRET" } }, now);
  assert.equal(s.status, "reported");
  assert.equal(s.result.key_state, "verified");
  assert.equal(s.independent_verification, false);
  assert.equal(s.key_sync, "not_checked");
  assert.equal(s.listener_identity, "not_checked");
  assert.equal(s.inference, "not_checked");
  assert.doesNotMatch(JSON.stringify(s), /SECRET|private_key/);
  const start = { ...job, action: "start_listener" };
  const started = normalizeMobileSetupEvidence({ ...ready, job: start, report: { ...receipt,
    action: "start_listener", listener_state: "start_requested" } }, now);
  assert.equal(started.result.listener_state, "start_requested");
  assert.equal(started.listener_identity, "not_checked");
  for (const changed of [{ ...receipt, key_state: "absent" }, { ...receipt, key_sync: "synced" },
    { ...receipt, inference_tested: true }, { ...receipt, action: "inspect_key" },
    { ...receipt, at: new Date(now - 2000).toISOString() }])
    assert.equal(normalizeMobileSetupEvidence({ ...ready, job, report: changed }, now).status, "unknown");
});
test("unreported jobs stay pending, stale receipts ignored, expired job allows retry", () => {
  assert.equal(normalizeMobileSetupEvidence({ ...ready, job }, now).pending, true);
  assert.equal(normalizeMobileSetupEvidence({ ...ready, job, report: { ...receipt, attempt: "c".repeat(32) } }, now).result, null);
  assert.equal(normalizeMobileSetupEvidence({ ...ready, job }, job.expires_at).status, "expired_without_report");
  assert.equal(normalizeMobileSetupEvidence({ ...ready, job, task_state: "Running" }, job.expires_at).pending, true);
  assert.equal(normalizeMobileSetupEvidence({ ...ready, job: { ...job, command: "secret" } }, now).task_trusted, false);
  assert.equal(normalizeMobileSetupEvidence({ ...ready, report: receipt }, now).status, "unknown");
});
test("unavailable native adapter and unconfirmed queue fail closed", async () => {
  const f = fixture({ inspect: async () => { throw Error("PRIVATE"); } });
  assert.equal((await f.controller.status()).status, "unknown");
  await assert.rejects(f.controller.preview({ operation: "inspect_key" }), /untrusted_or_busy/);
  const rejected = fixture({ queue: async () => ({ status: "not_queued" }) });
  await rejected.controller.preview({ operation: "inspect_key" });
  await assert.rejects(rejected.controller.run(confirm), /queue_unconfirmed/);
  await assert.rejects(rejected.controller.run(confirm), /expired_or_mismatch/);
});

test("sealed pairing import is bound to one confirmed plan",async()=>{
  const pairing={pairing_id:"a".repeat(48),ciphertext:"B".repeat(512)};
  assert.deepEqual(validateMobileSetupPreview({operation:"pairing_prepare"}),{operation:"pairing_prepare"});
  assert.deepEqual(validateMobileSetupPreview({operation:"pairing_import",pairing}),{operation:"pairing_import",pairing});
  assert.throws(()=>validateMobileSetupPreview({operation:"pairing_import",pairing:{...pairing,token:"SECRET"}}),/invalid_operation/);
  const f=fixture();
  await f.controller.preview({operation:"pairing_import",pairing});await f.controller.run(confirm);
  assert.deepEqual(f.jobs[0].pairing,pairing);assert.equal(f.jobs[0].action,"pairing_import");
  await assert.rejects(f.controller.run(confirm),/expired_or_mismatch/);
  const pub={pairing_id:pairing.pairing_id,n:"A".repeat(512),e:"AQAB"};
  const j={...job,action:"pairing_prepare"};
  const p={...receipt,action:"pairing_prepare",key_state:"absent",pairing:pub};
  assert.deepEqual(normalizeMobileSetupEvidence({...ready,job:j,report:p},now).result.pairing,pub);
  assert.equal(normalizeMobileSetupEvidence({...ready,job:j,report:{...p,pairing:{...pub,d:"PRIVATE"}}},now).status,"unknown");
});

 test("scheduler last-run metadata is bounded and cannot prove job completion",()=>{
  const raw={...ready,job,task_last_result:28,task_last_run_utc:new Date(now).toISOString()};
  const status=normalizeMobileSetupEvidence(raw,now);
  assert.equal(status.pending,true);assert.equal(status.result,null);
  assert.deepEqual(status.task_execution,{last_result:28,last_run_utc:raw.task_last_run_utc,last_run_matches_attempt_window:true});
  const stale=normalizeMobileSetupEvidence({...raw,task_last_run_utc:new Date(now-60000).toISOString()},now);
  assert.equal(stale.task_execution.last_run_matches_attempt_window,false);
  assert.equal(normalizeMobileSetupEvidence({...raw,task_last_result:4294967296},now).task_execution,undefined);
  assert.equal(normalizeMobileSetupEvidence({...raw,task_last_run_utc:new Date(now+1000).toISOString()},now).task_execution,undefined);
  assert.equal(normalizeMobileSetupEvidence({...raw,task_trusted:false},now).task_execution,undefined);
});
