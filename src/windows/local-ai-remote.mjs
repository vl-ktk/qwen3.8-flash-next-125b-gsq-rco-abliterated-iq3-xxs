import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const invoke = promisify(execFile);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const HEX32 = /^[a-f0-9]{32}$/;
const LIFETIME = 5 * 60 * 1000;
const JOB_LIFETIME = 24 * 60 * 60 * 1000;
const ALLOWED = new Set(["prepare", "repair"]);

export function validateLocalAiPrepare(args) {
  if (!args || Array.isArray(args) || typeof args !== "object" ||
      Object.keys(args).join() !== "operation" || !ALLOWED.has(args.operation)) fail("local_ai_invalid_operation");
  return { operation: args.operation };
}

export function validateLocalAiConfirm(args) {
  if (!args || Array.isArray(args) || typeof args !== "object" ||
      Object.keys(args).sort().join() !== "confirmation,plan_id" || !HEX32.test(args.plan_id) ||
      args.confirmation !== `CONFIRM KTK LOCAL AI ${args.plan_id}`) fail("local_ai_owner_confirmation_required");
  return { plan_id: args.plan_id, confirmation: args.confirmation };
}

export function validateLocalAiJob(job, now = Date.now()) {
  if (!job || Array.isArray(job) || typeof job !== "object" ||
      Object.keys(job).sort().join() !== "action,attempt,created_at,expires_at,schema" ||
      job.schema !== 1 || !ALLOWED.has(job.action) || !HEX32.test(job.attempt) ||
      !Number.isSafeInteger(job.created_at) || !Number.isSafeInteger(job.expires_at) ||
      job.created_at > now || job.expires_at <= now ||
      job.expires_at - job.created_at > JOB_LIFETIME) fail("local_ai_job_invalid_or_expired");
  return job;
}

// The updater may QUEUE a fixed user action, never run a model or any script
// selected by the MCP caller. A separate permission and 5-minute owner plan
// are mandatory. Readiness is observed, never guessed from a queued task.
export function createLocalAiRemoteController({
  inspect = async () => ({ status: "unknown", reason: "user_task_unverified" }),
  queue = async () => fail("local_ai_queue_not_configured"),
  now = () => Date.now(), newId = () => randomBytes(16).toString("hex"),
} = {}) {
  const plans = new Map();
  let busy = false;
  const status = async () => {
    const result = await inspect();
    const phase = result.installation_status ?? "unknown";
    const next = result.user_task_trusted !== true ? "reinstall_verified_user_updater" :
      phase === "failed" ? "prepare_repair_and_confirm_in_chat" :
        phase === "running" && result.job_status === "running" ? "check_install_status_later" :
          phase === "unknown" || phase === "running" ? "inspect_user_report_before_retry" :
          phase === "completed" ? "await_stage_4_manual_load_buttons" : "preview_then_confirm_in_chat";
    return { ...result, next_action: next, model_loaded: "unknown", model_load_control: "not_installed_stage_4",
      installs_model_on_status: false };
  };
  const preview = async args => {
    const { operation } = validateLocalAiPrepare(args);
    if (busy) fail("local_ai_busy");
    const existing = await status();
    const reason = existing.user_task_trusted !== true ? "local_ai_user_task_untrusted_or_missing" :
      existing.job_status === "running" ? "local_ai_job_running" : null;
    const details = { status: reason ? "blocked" : "ready_for_owner_confirmation", operation, reason,
      execution: "KTKQwenUserUpdater (the installed interactive Windows account, never SYSTEM)",
      hardware_readiness: existing.hardware_readiness ?? "unknown",
      model: "SC117 IQ3_XXS", strata: "0.2.17", expected_download_bytes: 76966598276,
      effect: "Queue only pinned Strata + SC117 download, verify and pack. No CUDA inference, model load/unload or user-selected commands.",
      risk: "Downloads approximately 77 GB and requires free SSD space, CUDA-capable NVIDIA GPU and an interactive Windows account. If the user is logged out, wait for that user's next login.",
      requires_pc_confirmation: false, requires_owner_chat_confirmation: true,
      next_action: reason ? "install_and_enrol_ktk_user_updater_first" : "confirm_in_chat",
      rollback: "Keep already verified shards; retry resumably. Never remove user files or reset Windows." };
    if (reason) return details;
    const planId = newId();
    if (!HEX32.test(planId)) fail("local_ai_nonce_unavailable");
    plans.clear();
    plans.set(planId, { operation, expires: now() + LIFETIME });
    return { ...details, plan_id: planId, expires_in_seconds: 300,
      owner_chat_confirmation: `CONFIRM KTK LOCAL AI ${planId}` };
  };
  const dispatch = async (args, operation) => {
    const { plan_id } = validateLocalAiConfirm(args);
    const entry = plans.get(plan_id);
    plans.delete(plan_id);
    if (!entry || entry.expires <= now() || entry.operation !== operation) fail("local_ai_plan_expired_or_mismatch");
    if (busy) fail("local_ai_busy");
    busy = true;
    try {
      const state = await status();
      if (state.user_task_trusted !== true || state.job_status === "running") fail("local_ai_user_task_untrusted_or_busy");
      const createdAt = now();
      const job = { schema: 1, action: operation, attempt: newId(), created_at: createdAt, expires_at: createdAt + JOB_LIFETIME };
      validateLocalAiJob(job, now());
      const result = await queue(job);
      return { status: result?.status === "queued" ? "queued" : "waiting_for_login",
        job_id: job.attempt, action: operation, local_model_started: false,
        note: "Queue accepted. Model files may download only in the original user's session; no inference or model load." };
    } finally { busy = false; }
  };
  return { preview, install: args => dispatch(args, "prepare"), repair: args => dispatch(args, "repair"),
    status, isBusy: () => busy };
}

// Exact Task Scheduler identity, binary and script. PATH is never inherited
// from an MCP request; no user, command or file path is a function argument.
export async function inspectKtkUserTask({ invokeCommand = invoke,
  windowsRoot = process.env.SystemRoot ?? "C:\\Windows" } = {}) {
  const exe = path.win32.join(windowsRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = `$ErrorActionPreference='Stop'; $t=Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath '\\' -ErrorAction Stop;
    $a=@($t.Actions); $p=$t.Principal; if ($a.Count -ne 1 -or $p.LogonType -ne 'Interactive' -or $p.RunLevel -ne 'Limited') { throw 'task_untrusted' };
    $exe=[string]$a[0].Execute; $args=[string]$a[0].Arguments;
    if (-not $exe.StartsWith('C:\\',[StringComparison]::OrdinalIgnoreCase) -and -not $exe.StartsWith('D:\\',[StringComparison]::OrdinalIgnoreCase)) { throw 'task_binary_untrusted' };
    if (-not $exe.EndsWith('\\AppData\\Local\\KTK\\UserUpdater\\bin\\node.exe',[StringComparison]::OrdinalIgnoreCase)) { throw 'task_binary_untrusted' };
    $expected=Join-Path (Split-Path $exe -Parent | Split-Path -Parent) 'Run-KTKUserUpdate.mjs';
    if ($args -cne ('"'+$expected+'"')) { throw 'task_entry_untrusted' };
    $root=Split-Path $expected -Parent; $ownerPath=Join-Path $root 'owner.json';
    if (-not (Test-Path -LiteralPath $ownerPath -PathType Leaf)) { throw 'task_owner_missing' };
    $marker=Get-Content -LiteralPath $ownerPath -Raw | ConvertFrom-Json;
    $sid=[string]$p.UserId;
    if ($sid -notmatch '^S-1-') { $sid=([Security.Principal.NTAccount]::new($sid)).Translate([Security.Principal.SecurityIdentifier]).Value };
    if ($marker.schema -ne 1 -or $marker.sid -cne $sid -or $sid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { throw 'task_owner_mismatch' };
    $result=[ordered]@{user_task_trusted=$true;job_status=[string]$t.State;installation_status='not_started'};
    # Report only whether the two fixed, already-validated action files exist.
    # Do not return user paths, task arguments or arbitrary Task Scheduler logs.
    $result.task_binary_present=Test-Path -LiteralPath $exe -PathType Leaf;
    $result.task_entry_present=Test-Path -LiteralPath $expected -PathType Leaf;
    # Task Scheduler's own last-run code reveals whether Windows actually
    # launched this exact trusted task. Never inspect its output or user logs.
    try {
      $taskInfo=Get-ScheduledTaskInfo -TaskName 'KTKQwenUserUpdater' -TaskPath '\' -ErrorAction Stop;
      $result.task_last_result=[int64]$taskInfo.LastTaskResult;
      $result.task_last_run_utc=$taskInfo.LastRunTime.ToUniversalTime().ToString('o');
    } catch { $result.task_last_info='unavailable' };
    # Last relevant Task Scheduler event is the only bounded evidence when
    # LastTaskResult is unavailable. Never emit message/XML/user identifiers.
    try {
      $filter=@{LogName='Microsoft-Windows-TaskScheduler/Operational';Id=@(100,101,102,103,200,201,203);StartTime=(Get-Date).AddHours(-6)};
      foreach ($event in @(Get-WinEvent -FilterHashtable $filter -MaxEvents 100 -ErrorAction Stop)) {
        $data=@{};
        foreach ($field in @(([xml]$event.ToXml()).Event.EventData.Data)) {
          if ($field.Name -in @('TaskName','ResultCode','ErrorCode')) { $data[[string]$field.Name]=[string]$field.'#text' }
        };
        if ($data.TaskName -cne '\\KTKQwenUserUpdater') { continue };
        $result.task_event_id=[int]$event.Id;
        $result.task_event_utc=$event.TimeCreated.ToUniversalTime().ToString('o');
        $rawCode=[string]$(if ($data.ContainsKey('ResultCode')) { $data.ResultCode } else { $data.ErrorCode });
        if ($rawCode -cmatch '^0x[0-9A-Fa-f]{1,8}$') { $result.task_event_result=[Convert]::ToInt64($rawCode.Substring(2),16) }
        elseif ($rawCode -cmatch '^\\d{1,10}$' -and [long]$rawCode -le 4294967295) { $result.task_event_result=[long]$rawCode };
        break;
      };
    } catch { $result.task_events='unavailable' };
    function Read-KTKLocalAIReport([string]$reportPath) {
      try { $item=Get-Item -LiteralPath $reportPath -Force -ErrorAction Stop }
      catch [System.Management.Automation.ItemNotFoundException] { return $null };
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
          $item.Length -lt 1 -or $item.Length -gt 4096) { throw 'local_ai_report_untrusted' };
      $report=Get-Content -LiteralPath $reportPath -Raw -ErrorAction Stop | ConvertFrom-Json;
      if ($report.schema -ne 1) { throw 'local_ai_report_untrusted' };
      return $report;
    };
    try {
      $ktkRoot=Split-Path $root -Parent;
      $localAiRoot=Join-Path $ktkRoot 'LocalAI';
      foreach ($directory in @((Split-Path $ktkRoot -Parent),$ktkRoot,$localAiRoot)) {
        $dir=Get-Item -LiteralPath $directory -Force -ErrorAction Stop;
        if (-not $dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'local_ai_report_untrusted' };
      };
      $reportPath=Join-Path $ktkRoot 'LocalAI\\status.json';
      $resultPath=Join-Path $ktkRoot 'LocalAI\\result.json';
      $report=Read-KTKLocalAIReport $reportPath;
      $result.installation_report_state='missing';
      if ($report.source -ceq 'KTK_user_local_ai_job') {
        $entryFailure=$report.status -ceq 'failed' -and $report.phase -ceq 'entrypoint' -and
          -not $report.PSObject.Properties['attempt'];
        if ($report.status -cnotin @('running','completed','failed') -or
            (-not $entryFailure -and [string]$report.attempt -cnotmatch '^[a-f0-9]{32}$') -or
            [string]$report.at -cnotmatch '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z$') { throw 'local_ai_report_untrusted' };
        if ($report.status -ceq 'completed') {
          $completed=Read-KTKLocalAIReport $resultPath;
          if ($completed.source -cne 'KTK_user_local_ai_job' -or $completed.attempt -cne $report.attempt -or
              $completed.status -cne 'files_prepared_no_inference' -or
              $completed.model_hashes_verified_now -isnot [bool]) { throw 'local_ai_report_untrusted' };
          $result.file_sha256_verified_during_this_attempt=$completed.model_hashes_verified_now;
        };
        $result.installation_report_state='reported';
        $result.installation_reported_at=[string]$report.at;
        $result.installation_attempt=[string]$report.attempt;
        $result.installation_status=[string]$report.status;
        $result.phase=[string]$report.phase;
        if ($report.code) { $result.code=[string]$report.code };
        if ($null -ne $report.bytes_done) { $result.bytes_done=$report.bytes_done };
        if ($null -ne $report.bytes_total) { $result.bytes_total=$report.bytes_total };
        if ($null -ne $report.file_index) { $result.file_index=$report.file_index };
        if ($null -ne $report.files_total) { $result.files_total=$report.files_total };
      } elseif ($null -eq $report -or (-not $report.PSObject.Properties['source'] -and $report.status -cin @('running','failed','cancelled'))) {
        # Older Setup GUI reports share this directory, and do not include
        # a job attempt. They are historical evidence only.
        $completed=Read-KTKLocalAIReport $resultPath;
        if ($null -ne $completed -and -not $completed.PSObject.Properties['source'] -and
            $completed.status -cin @('passed','failed','cancelled')) {
          $result.gui_last_status=[string]$completed.status;
          $result.gui_last_code=[string]$completed.code;
          $result.gui_last_at=[string]$completed.at;
        };
      } else { throw 'local_ai_report_untrusted' };
    } catch [System.Management.Automation.ItemNotFoundException] {
      $result.installation_report_state='missing';
    } catch {
      $result.installation_report_state='unavailable';
      $result.installation_status='unknown';
    };
    [pscustomobject]$result | ConvertTo-Json -Compress`;
  try {
    const result = await invokeCommand(exe, ["-NoProfile", "-NonInteractive", "-Command", script],
      { shell: false, windowsHide: true, timeout: 12000, maxBuffer: 4096 });
    const value = JSON.parse(result.stdout);
    if (value.user_task_trusted !== true || !["not_started", "running", "completed", "failed", "unknown"].includes(value.installation_status)) fail("local_ai_status_invalid");
    const phase = typeof value.phase === "string" && /^[a-z0-9_]{1,70}$/.test(value.phase) ? value.phase : "unknown";
    const code = typeof value.code === "string" && /^[a-z][a-z0-9_]{2,80}$/.test(value.code) ? value.code : undefined;
    const taskState = ["Ready", "Running", "Queued", "Disabled"].includes(value.job_status) ? value.job_status : "unknown";
    const lastResult = Number.isSafeInteger(value.task_last_result) && value.task_last_result >= -2147483648 && value.task_last_result <= 4294967295 ? value.task_last_result : null;
    const lastRun = typeof value.task_last_run_utc === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value.task_last_run_utc) ? value.task_last_run_utc : null;
    const taskEventId = [100, 101, 102, 103, 200, 201, 203].includes(value.task_event_id) ? value.task_event_id : null;
    const taskEventAt = typeof value.task_event_utc === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value.task_event_utc) ? value.task_event_utc : null;
    const taskEventResult = Number.isSafeInteger(value.task_event_result) && value.task_event_result >= 0 && value.task_event_result <= 4294967295 ? value.task_event_result : null;
    const progress = [value.bytes_done, value.bytes_total].every(x => Number.isSafeInteger(x) && x >= 0) && value.bytes_done <= value.bytes_total ?
      { bytes_done: value.bytes_done, bytes_total: value.bytes_total } : {};
    const files = [value.file_index, value.files_total].every(x => Number.isSafeInteger(x) && x > 0) && value.file_index <= value.files_total && value.files_total <= 6 ?
      { file_index: value.file_index, files_total: value.files_total } : {};
    const guiStatus = ["passed", "failed", "cancelled"].includes(value.gui_last_status) ? value.gui_last_status : null;
    const guiCode = typeof value.gui_last_code === "string" && /^[a-z][a-z0-9_]{2,80}$/.test(value.gui_last_code) ? value.gui_last_code : null;
    const reportDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) &&
      Number.isFinite(Date.parse(value)) ? value : null;
    const guiAt = reportDate(value.gui_last_at);
    const reportedAt = reportDate(value.installation_reported_at);
    const reportState = ["missing", "reported", "unavailable"].includes(value.installation_report_state) ? value.installation_report_state : "unknown";
    // User-controlled GUI reports are NEVER independent proof of a successful
    // install, verified inference or a currently running model.
    const guiReport = guiStatus && guiCode && guiAt ? { source: "user_gui_unverified", last_status: guiStatus,
      last_code: guiCode, reported_at_utc: guiAt, independent_verification: false } : null;
    return { user_task_trusted: true, job_status: taskState === "Running" ? "running" : "not_running",
      task_state: taskState, task_last_result: lastResult, task_last_run_utc: lastRun,
      task_binary_present: typeof value.task_binary_present === "boolean" ? value.task_binary_present : null,
      task_entry_present: typeof value.task_entry_present === "boolean" ? value.task_entry_present : null,
      task_last_info: value.task_last_info === "unavailable" ? "unavailable" : "unknown",
      task_event_id: taskEventId, task_event_utc: taskEventAt, task_event_result: taskEventResult,
      task_events: value.task_events === "unavailable" ? "unavailable" : "unknown",
      installation_status: value.installation_status, installation_report_state: reportState,
      ...(reportedAt ? { installation_reported_at: reportedAt } : {}),
      ...(reportedAt && typeof value.installation_attempt === "string" && HEX32.test(value.installation_attempt) ?
        { installation_attempt: value.installation_attempt } : {}),
      phase, ...(code ? { code } : {}), ...progress, ...files,
      ...(guiReport ? { gui_last_report: guiReport } : {}),
      ...(typeof value.file_sha256_verified_during_this_attempt === "boolean" ? { file_sha256_verified_during_this_attempt: value.file_sha256_verified_during_this_attempt } : {}) };
  } catch { return { user_task_trusted: false, job_status: "unknown", reason: "task_missing_untrusted_or_logged_out" }; }
}

// SYSTEM-owned, same fixed public directory as the verified MCP release.
// An ACL must grant Users read-only and only SYSTEM/Admins write, enforced by
// the installer. Refuse a missing directory instead of creating an unsafe one.
export async function queueKtkLocalAiJob(job, { dataRoot, invokeCommand = invoke } = {}) {
  validateLocalAiJob(job);
  const publicDir = path.join(dataRoot, "public");
  const dir = await lstat(publicDir).catch(() => fail("local_ai_public_directory_missing"));
  if (!dir.isDirectory() || dir.isSymbolicLink()) fail("local_ai_public_directory_untrusted");
  const file = path.join(publicDir, "local-ai-job.json");
  const previous = await lstat(file).catch(error => error?.code === "ENOENT" ? null : fail("local_ai_existing_job_untrusted"));
  if (previous && (!previous.isFile() || previous.isSymbolicLink() || previous.size > 2048)) fail("local_ai_existing_job_untrusted");
  const tmp = path.join(publicDir, `local-ai-job-${randomBytes(16).toString("hex")}.tmp`);
  await writeFile(tmp, JSON.stringify(job), { flag: "wx", mode: 0o600 });
  try { await rename(tmp, file); } catch { fail("local_ai_job_write_failed"); }
  const schtasks = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "schtasks.exe");
  try {
    await invokeCommand(schtasks, ["/run", "/tn", "KTKQwenUserUpdater"],
      { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 4096 });
    return { status: "queued" };
  } catch { return { status: "waiting_for_login" }; }
}
