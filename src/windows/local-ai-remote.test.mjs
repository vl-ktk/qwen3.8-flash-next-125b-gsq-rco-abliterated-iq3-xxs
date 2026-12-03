import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { callLocalUpdater, createUpdaterServer } from "./remote-update.mjs";
import { createLocalAiRemoteController, inspectKtkUserTask, queueKtkLocalAiJob,
  validateLocalAiConfirm, validateLocalAiJob, validateLocalAiPrepare } from "./local-ai-remote.mjs";

const id = "a".repeat(32);
const ready = () => ({ user_task_trusted: true, job_status: "not_running", installation_status: "not_started" });

test("local AI arguments never accept an exe, path, URL or unconfirmed job", () => {
  assert.deepEqual(validateLocalAiPrepare({ operation: "prepare" }), { operation: "prepare" });
  for (const args of [{ operation: "launch" }, { operation: "prepare", path: "C:\\Windows" }, {}, null])
    assert.throws(() => validateLocalAiPrepare(args), /local_ai_invalid_operation/);
  assert.deepEqual(validateLocalAiConfirm({ plan_id: id, confirmation: `CONFIRM KTK LOCAL AI ${id}` }).plan_id, id);
  for (const args of [{ plan_id: id, confirmation: "yes" }, { plan_id: id, confirmation: `CONFIRM KTK LOCAL AI ${id}`, shell: "cmd" }])
    assert.throws(() => validateLocalAiConfirm(args), /local_ai_owner_confirmation_required/);
  assert.throws(() => validateLocalAiJob({ schema: 1, action: "prepare", attempt: id, created_at: 0, expires_at: 10 }, 11), /expired/);
});

test("confirmation is operation-bound, five minutes, single-use and never starts model", async () => {
  let clock = 1000, queued = [];
  const controller = createLocalAiRemoteController({ now: () => clock, newId: () => id,
    inspect: async () => ready(), queue: async job => { queued.push(job); return { status: "queued" }; } });
  const plan = await controller.preview({ operation: "prepare" });
  assert.equal(plan.status, "ready_for_owner_confirmation");
  assert.equal(plan.requires_pc_confirmation, false);
  assert.equal(plan.expected_download_bytes, 76966598276);
  const confirmation = { plan_id: plan.plan_id, confirmation: plan.owner_chat_confirmation };
  await assert.rejects(() => controller.repair(confirmation), /mismatch/);
  await assert.rejects(() => controller.install(confirmation), /mismatch/);
  const plan2 = await controller.preview({ operation: "prepare" });
  const result = await controller.install({ plan_id: plan2.plan_id, confirmation: plan2.owner_chat_confirmation });
  assert.equal(result.status, "queued");
  assert.equal(result.local_model_started, false);
  assert.equal(queued.length, 1);
  assert.deepEqual(Object.keys(queued[0]).sort(), ["action", "attempt", "created_at", "expires_at", "schema"]);
  await assert.rejects(() => controller.install(confirmation), /mismatch/);
  const plan3 = await controller.preview({ operation: "repair" });
  clock += 300001;
  await assert.rejects(() => controller.repair({ plan_id: plan3.plan_id, confirmation: plan3.owner_chat_confirmation }), /expired/);
  assert.equal(queued.length, 1);
});

test("untrusted Windows user task blocks remote model preparation", async () => {
  const controller = createLocalAiRemoteController({ inspect: async () => ({ user_task_trusted: false }) });
  assert.equal((await controller.preview({ operation: "prepare" })).status, "blocked");
  const trusted = await inspectKtkUserTask({ invokeCommand: async () => ({ stdout: JSON.stringify(ready()) }) });
  assert.equal(trusted.user_task_trusted, true);
  assert.equal(trusted.installation_status, "not_started");
  assert.equal(trusted.task_last_result, null);
  const unsafe = await inspectKtkUserTask({ invokeCommand: async () => ({ stdout: JSON.stringify({ user_task_trusted: true, installation_status: "anything" }) }) });
  assert.equal(unsafe.user_task_trusted, false);
});

test("trusted task read-only diagnostics report bounded Task Scheduler result without exposing user data", async () => {
  let observed;
  const result = await inspectKtkUserTask({ invokeCommand: async (exe, args, options) => {
    observed = { exe, args, options };
    return { stdout: JSON.stringify({ ...ready(), job_status: "Ready", task_last_result: 2147942402,
      task_last_run_utc: "2026-11-21T15:23:00.0000000Z",
      task_binary_present: true, task_entry_present: true, task_event_id: 101,
      task_event_utc: "2026-11-21T15:23:01.0000000Z", task_event_result: 2147942402 }) };
  } });
  assert.equal(result.task_state, "Ready");
  assert.equal(result.task_last_result, 2147942402);
  assert.equal(result.task_last_run_utc, "2026-11-21T15:23:00.0000000Z");
  assert.equal(result.task_binary_present, true);
  assert.equal(result.task_entry_present, true);
  assert.equal(result.task_event_id, 101);
  assert.equal(result.task_event_utc, "2026-11-21T15:23:01.0000000Z");
  assert.equal(result.task_event_result, 2147942402);
  assert.equal(observed.options.shell, false);
  assert.match(observed.args[3], /Get-ScheduledTaskInfo -TaskName 'KTKQwenUserUpdater'/);
  assert.match(observed.args[3], /Microsoft-Windows-TaskScheduler\/Operational/);
  assert.match(observed.args[3], /TaskName/);
  assert.doesNotMatch(observed.args[3], /Write-Output.*Get-WinEvent/);
  assert.doesNotMatch(JSON.stringify(result), /user_name|windows_password|command_line|stderr/i);
  const malformed = await inspectKtkUserTask({ invokeCommand: async () => ({ stdout: JSON.stringify({ ...ready(),
    job_status: "C:\\evil", task_last_result: "win32_error_secret", task_last_run_utc: "bad",
    task_binary_present: "C:\\user", task_entry_present: "secret", task_event_id: 999,
    task_event_utc: "C:\\users", task_event_result: "HRESULT_secret" }) }) });
  assert.equal(malformed.user_task_trusted, true);
  assert.equal(malformed.task_state, "unknown");
  assert.equal(malformed.task_last_result, null);
  assert.equal(malformed.task_last_run_utc, null);
  assert.equal(malformed.task_binary_present, null);
  assert.equal(malformed.task_entry_present, null);
  assert.equal(malformed.task_event_id, null);
  assert.equal(malformed.task_event_utc, null);
  assert.equal(malformed.task_event_result, null);
});

test("task status reports unavailable Windows metadata as bounded codes only", async () => {
  const result = await inspectKtkUserTask({ invokeCommand: async () => ({ stdout: JSON.stringify({
    ...ready(), job_status: "Ready", task_last_info: "unavailable", task_events: "unavailable",
    task_binary_present: false, task_entry_present: false,
  }) }) });
  assert.equal(result.user_task_trusted, true);
  assert.equal(result.task_last_info, "unavailable");
  assert.equal(result.task_events, "unavailable");
  assert.equal(result.task_binary_present, false);
  assert.equal(result.task_entry_present, false);
});

test("interactive GUI result is read-only unverified history, never promoted to installed", async () => {
  let observedScript;
  const result = await inspectKtkUserTask({ invokeCommand: async (_exe, args) => {
    observedScript = args[3];
    return { stdout: JSON.stringify({ ...ready(), job_status: "Ready", gui_last_status: "passed",
      gui_last_code: "localai_installed_tested", gui_last_at: "2026-11-21T21:34:31.000Z" }) };
  } });
  assert.equal(result.user_task_trusted, true);
  assert.equal(result.installation_status, "not_started");
  assert.equal(result.model_loaded, undefined);
  assert.deepEqual(result.gui_last_report, { source: "user_gui_unverified", last_status: "passed",
    last_code: "localai_installed_tested", reported_at_utc: "2026-11-21T21:34:31.000Z",
    independent_verification: false });
  assert.match(observedScript, /LocalAI\\result\.json/);
  assert.ok(observedScript.includes("'LocalAI\\status.json'"));
  assert.ok(observedScript.includes("'LocalAI\\result.json'"));
  assert.ok(!observedScript.includes("'LocalAIstatus.json'"));
  assert.match(observedScript, /FileAttributes\]::ReparsePoint/);
  assert.match(observedScript, /-gt 4096/);
  assert.match(observedScript, /report\.source -ceq 'KTK_user_local_ai_job'/);
  assert.match(observedScript, /completed\.PSObject\.Properties\['source'\]/);
});

test("malformed GUI output cannot impersonate success, leak a path or alter job status", async () => {
  for (const gui of [
    { gui_last_status: "passed", gui_last_code: "C:\\Users\\Secret", gui_last_at: "2026-11-21T21:34:31.000Z" },
    { gui_last_status: "passed", gui_last_code: "localai_installed_tested", gui_last_at: "yesterday" },
    { gui_last_status: "successful", gui_last_code: "localai_installed_tested", gui_last_at: "2026-11-21T21:34:31.000Z" },
    { gui_last_status: "passed", gui_last_code: "localai_installed_tested", gui_last_at: "2026-99-99T21:34:31Z" },
  ]) {
    const result = await inspectKtkUserTask({ invokeCommand: async () => ({ stdout: JSON.stringify({
      ...ready(), ...gui,
    }) }) });
    assert.equal(result.user_task_trusted, true);
    assert.equal(result.installation_status, "not_started");
    assert.equal(result.gui_last_report, undefined);
  }
  const failed = await inspectKtkUserTask({ invokeCommand: async () => ({ stdout: JSON.stringify({
    ...ready(), gui_last_status: "failed", gui_last_code: "strata_command_failed",
    gui_last_at: "2026-11-21T21:34:31Z",
  }) }) });
  assert.equal(failed.gui_last_report?.last_status, "failed");
  assert.equal(failed.gui_last_report?.independent_verification, false);
});

test("Windows PowerShell reads the exact user receipt and rejects a mixed attempt", { skip: process.platform !== "win32" }, async t => {
  const fixture = await mkdtemp(path.join(os.tmpdir(), "ktk-local-ai-receipt-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const ktk = path.join(fixture, "AppData", "Local", "KTK");
  const runner = path.join(ktk, "UserUpdater");
  const reports = path.join(ktk, "LocalAI");
  await mkdir(runner, { recursive: true });
  await mkdir(reports);
  const writeJson = (file, value) => writeFile(file, JSON.stringify(value));
  await writeJson(path.join(runner, "owner.json"), { schema: 1, sid: "S-1-5-21-111-222-333-1001" });
  const at = "2026-11-22T13:10:00.000Z";
  const evidence = { schema: 1, source: "KTK_user_local_ai_job", attempt: id, at };
  await writeJson(path.join(reports, "status.json"), { ...evidence, status: "completed", phase: "files_prepared_no_inference" });

  const literal = value => "'" + value.replaceAll("'", "''") + "'";
  const taskFixture = `
    function Get-ScheduledTask {
      [pscustomobject]@{
        State='Ready'
        Actions=@([pscustomobject]@{
          Execute=${literal(path.join(runner, "bin", "node.exe"))}
          Arguments=${literal('"' + path.join(runner, "Run-KTKUserUpdate.mjs") + '"')}
        })
        Principal=[pscustomobject]@{LogonType='Interactive';RunLevel='Limited';UserId='S-1-5-21-111-222-333-1001'}
      }
    }
    function Get-ScheduledTaskInfo { throw 'fixture_unavailable' }
    function Get-WinEvent { throw 'fixture_unavailable' }
  `;
  const invokeCommand = (exe, args, options) => promisify(execFile)(exe, [...args.slice(0, 3), taskFixture + args[3]], options);

  const resultPath = path.join(reports, "result.json");
  const completion = { ...evidence, status: "files_prepared_no_inference", model_hashes_verified_now: true };
  await writeJson(resultPath, completion);
  const observed = await inspectKtkUserTask({ invokeCommand });
  assert.equal(observed.user_task_trusted, true);
  assert.equal(observed.installation_status, "completed");
  assert.equal(observed.installation_report_state, "reported");
  assert.equal(observed.installation_attempt, id);
  assert.equal(observed.installation_reported_at, at);
  assert.equal(observed.file_sha256_verified_during_this_attempt, true);

  await writeJson(resultPath, { ...completion, attempt: "b".repeat(32) });
  const mixed = await inspectKtkUserTask({ invokeCommand });
  assert.equal(mixed.user_task_trusted, true);
  assert.equal(mixed.installation_status, "unknown");
  assert.equal(mixed.installation_report_state, "unavailable");
  assert.equal(mixed.file_sha256_verified_during_this_attempt, undefined);

  await writeJson(path.join(reports, "status.json"), { schema: 1, source: evidence.source, at,
    status: "failed", phase: "entrypoint", code: "local_ai_user_file_missing" });
  const entry = await inspectKtkUserTask({ invokeCommand });
  assert.equal(entry.installation_status, "failed");
  assert.equal(entry.installation_reported_at, at);
  assert.equal(entry.installation_attempt, undefined);
  assert.equal(entry.code, "local_ai_user_file_missing");

  await rm(path.join(reports, "status.json"));
  await rm(resultPath);
  const missing = await inspectKtkUserTask({ invokeCommand });
  assert.equal(missing.user_task_trusted, true);
  assert.equal(missing.installation_status, "not_started");
  assert.equal(missing.installation_report_state, "missing");
});

test("SYSTEM queues only a validated fixed user task job in pre-existing protected folder", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-local-ai-queue-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "public"));
  const job = { schema: 1, action: "prepare", attempt: id, created_at: Date.now() - 10, expires_at: Date.now() + 60000 };
  let execution;
  const outcome = await queueKtkLocalAiJob(job, { dataRoot: dir, invokeCommand: async (file, args, options) => {
    execution = { file, args, options };
  } });
  assert.equal(outcome.status, "queued");
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, "public", "local-ai-job.json"))), job);
  assert.deepEqual(execution.args, ["/run", "/tn", "KTKQwenUserUpdater"]);
  assert.equal(execution.options.shell, false);
  await assert.rejects(() => queueKtkLocalAiJob({ ...job, action: "powershell" }, { dataRoot: dir }), /invalid/);
  await assert.rejects(() => queueKtkLocalAiJob(job, { dataRoot: path.join(dir, "missing") }), /missing/);
});

test("loopback signed Stage 3 API separates previews, confirmations, status and replay", async t => {
  const keyText = randomBytes(32).toString("base64url");
  const controller = createLocalAiRemoteController({ inspect: async () => ready(), queue: async () => ({ status: "queued" }) });
  const server = createUpdaterServer({ keyText, port: 0, dataRoot: os.tmpdir(), pcLocalAi: controller });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/local-ai/status`)).status, 403);
  assert.equal((await callLocalUpdater("local_ai_status", null, { keyText, port })).model_loaded, "unknown");
  const plan = await callLocalUpdater("local_ai_preview", { operation: "prepare" }, { keyText, port });
  assert.equal(plan.status, "ready_for_owner_confirmation");
  const result = await callLocalUpdater("local_ai_install", { plan_id: plan.plan_id, confirmation: plan.owner_chat_confirmation }, { keyText, port });
  assert.equal(result.status, "queued");
  await assert.rejects(() => callLocalUpdater("local_ai_install", { plan_id: plan.plan_id, confirmation: plan.owner_chat_confirmation }, { keyText, port }), /updater_unavailable/);
});


test("confirmed local AI jobs retain their exact lifetime when the clock ticks during dispatch", async () => {
  let clock = 1000;
  const queued = [];
  const controller = createLocalAiRemoteController({
    now: () => clock++, newId: () => id,
    inspect: async () => ready(), queue: async job => { queued.push(job); return { status: "queued" }; },
  });
  const plan = await controller.preview({ operation: "prepare" });
  const result = await controller.install({ plan_id: plan.plan_id, confirmation: plan.owner_chat_confirmation });
  assert.equal(result.status, "queued");
  assert.equal(queued.length, 1);
  assert.equal(queued[0].expires_at - queued[0].created_at, 86400000);
  assert.equal(result.local_model_started, false);
});
