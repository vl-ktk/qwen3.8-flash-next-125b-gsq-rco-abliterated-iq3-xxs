import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { inspectKtkUserTask } from "./local-ai-remote.mjs";

const invoke = promisify(execFile);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const ID = /^[a-f0-9]{32}$/;
export function validateAcceptanceConfirmation(args) {
  if (!args || Array.isArray(args) || Object.keys(args).sort().join() !== "confirmation,plan_id" ||
      !ID.test(args.plan_id ?? "") || args.confirmation !== `CONFIRM KTK CUDA ACCEPTANCE ${args.plan_id}`) fail("acceptance_owner_confirmation_required");
  return { plan_id: args.plan_id, confirmation: args.confirmation };
}

export function createAcceptanceController({ inspectPreparation = inspectKtkUserTask,
  inspect = inspectKtkAcceptanceTask, queue = queueKtkAcceptanceJob,
  now = Date.now, newId = () => randomBytes(16).toString("hex") } = {}) {
  let plan = null;
  let busy = false;
  const status = () => inspect();
  const ready = async () => {
    const preparation = await inspectPreparation();
    const task = await status();
    if (preparation.user_task_trusted !== true || preparation.installation_status !== "completed" ||
        preparation.job_status === "running") fail("acceptance_preparation_not_complete");
    if (task.task_trusted !== true || task.task_state !== "Ready") fail("acceptance_task_not_ready");
    return task;
  };
  return {
    status, isBusy: () => busy,
    async preview() {
      if (busy) fail("acceptance_busy");
      await ready();
      const id = newId();
      if (!ID.test(id)) fail("acceptance_nonce_unavailable");
      plan = { id, expires: now() + 300000 };
      return { status: "ready_for_owner_confirmation", plan_id: id, expires_in_seconds: 300,
        owner_chat_confirmation: `CONFIRM KTK CUDA ACCEPTANCE ${id}`,
        effect: "Rehash all six pinned SC117 files; explicitly run one CUDA inference test and two local-chat load/generate/unload cycles in the original limited Windows account. Stop every owned runtime.",
        starts_model: true, autoload_enabled: false, task_has_startup_trigger: false,
        requires_owner_chat_confirmation: true, requires_pc_confirmation: false };
    },
    async run(args) {
      const { plan_id } = validateAcceptanceConfirmation(args);
      const current = plan; plan = null;
      if (!current || current.id !== plan_id || current.expires <= now()) fail("acceptance_plan_expired_or_mismatch");
      if (busy) fail("acceptance_busy");
      busy = true;
      try {
        await ready();
        const attempt = newId();
        if (!ID.test(attempt)) fail("acceptance_nonce_unavailable");
        const job = { schema: 1, action: "cuda_manual_acceptance", attempt,
          created_at: now(), expires_at: now() + 120000 };
        await queue(job);
        return { status: "queued", attempt, starts_model: true, completion_verified: false };
      } finally { busy = false; }
    },
  };
}

export async function queueKtkAcceptanceJob(job, { dataRoot, invokeCommand = invoke } = {}) {
  if (job?.schema !== 1 || job.action !== "cuda_manual_acceptance" || !ID.test(job.attempt ?? "") ||
      !Number.isSafeInteger(job.created_at) || !Number.isSafeInteger(job.expires_at) ||
      job.expires_at <= job.created_at || job.expires_at - job.created_at > 120000 ||
      Object.keys(job).sort().join() !== "action,attempt,created_at,expires_at,schema") fail("acceptance_job_invalid");
  const dir = path.join(dataRoot, "public");
  const meta = await lstat(dir);
  if (!meta.isDirectory() || meta.isSymbolicLink()) fail("acceptance_directory_untrusted");
  const file = path.join(dir, "cuda-acceptance-job.json");
  const previous = await lstat(file).catch(error => error?.code === "ENOENT" ? null : fail("acceptance_job_unavailable"));
  if (previous && (!previous.isFile() || previous.isSymbolicLink() || previous.size > 2048)) fail("acceptance_job_untrusted");
  const temp = path.join(dir, "cuda-acceptance-" + randomBytes(16).toString("hex") + ".tmp");
  await writeFile(temp, JSON.stringify(job), { flag: "wx", mode: 0o600 });
  await rename(temp, file);
  const exe = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "schtasks.exe");
  try { await invokeCommand(exe, ["/run", "/tn", "KTKQwenCUDAAcceptance"],
    { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 4096 }); }
  catch { fail("acceptance_task_start_failed"); }
}

export async function inspectKtkAcceptanceTask({ invokeCommand = invoke } = {}) {
  const script = `$ErrorActionPreference='Stop';
    $u=Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath '\\' -ErrorAction Stop;
    $t=Get-ScheduledTask -TaskName 'KTKQwenCUDAAcceptance' -TaskPath '\\' -ErrorAction Stop;
    if (@($u.Actions).Count -ne 1 -or @($t.Actions).Count -ne 1 -or @($t.Triggers | Where-Object { $null -ne $_ }).Count -ne 0 -or
        $t.Principal.LogonType -ne 'Interactive' -or $t.Principal.RunLevel -ne 'Limited') { throw 'acceptance_task_untrusted' };
    $node=[string]$u.Actions[0].Execute;
    if ($node -cnotmatch '(?i)^[CD]:\\\\.+\\\\AppData\\\\Local\\\\KTK\\\\UserUpdater\\\\bin\\\\node\\.exe$') { throw 'acceptance_path_untrusted' };
    $root=Split-Path (Split-Path $node -Parent) -Parent;
    if ([string]$t.Actions[0].Execute -cne $node -or [string]$t.Actions[0].Arguments -cne ('"'+(Join-Path $root 'Run-KTKCUDAAcceptance.mjs')+'"')) { throw 'acceptance_action_untrusted' };
    $sid=[string]$t.Principal.UserId;if ($sid -notmatch '^S-1-') { $sid=([Security.Principal.NTAccount]::new($sid)).Translate([Security.Principal.SecurityIdentifier]).Value };
    $userSid=[string]$u.Principal.UserId;if ($userSid -notmatch '^S-1-') { $userSid=([Security.Principal.NTAccount]::new($userSid)).Translate([Security.Principal.SecurityIdentifier]).Value };
    if ($sid -cne $userSid -or $sid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { throw 'acceptance_owner_untrusted' };
    $ktk=Split-Path $root -Parent;$local=Split-Path $ktk -Parent;$reports=Join-Path $ktk 'LocalAI';
    foreach ($dir in @($local,$ktk,$root,$reports)) { $item=Get-Item -LiteralPath $dir -Force -ErrorAction Stop;
      if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'acceptance_directory_untrusted' } };
    foreach ($file in @((Join-Path $root 'owner.json'),(Join-Path $root 'Run-KTKCUDAAcceptance.mjs'),$node)) {
      $item=Get-Item -LiteralPath $file -Force -ErrorAction Stop;
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Length -lt 1) { throw 'acceptance_file_untrusted' } };
    $owner=Get-Content -LiteralPath (Join-Path $root 'owner.json') -Raw|ConvertFrom-Json;
    if ($owner.schema -ne 1 -or [string]$owner.sid -cne $sid) { throw 'acceptance_owner_untrusted' };
    $info=Get-ScheduledTaskInfo -TaskName 'KTKQwenCUDAAcceptance' -TaskPath '\\' -ErrorAction Stop;
    $lastRun=$null;if ($info.LastRunTime.Year -gt 2000) { $lastRun=$info.LastRunTime.ToUniversalTime().ToString('o') };
    $out=@{task_trusted=$true;task_state=[string]$t.State;task_last_result=[long]$info.LastTaskResult;task_last_run_utc=$lastRun;report=$null};
    $file=Join-Path $reports 'cuda-acceptance.json';
    if (Test-Path -LiteralPath $file) {
      $item=Get-Item -LiteralPath $file -Force -ErrorAction Stop;
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Length -gt 4096 -or $item.Length -lt 1) { throw 'acceptance_report_untrusted' };
      $out.report=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json;
      $job=Get-Content -LiteralPath (Join-Path $env:ProgramData 'KTK\\Updater\\public\\cuda-acceptance-job.json') -Raw|ConvertFrom-Json;
      if ($out.report.attempt -cne $job.attempt) { $out.report=$null };
    };
    $out|ConvertTo-Json -Depth 6 -Compress`;
  const sys = process.env.SystemRoot ?? "C:\\Windows";
  try {
    const result = await invokeCommand(path.win32.join(sys, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script], { shell: false, windowsHide: true, timeout: 12000, maxBuffer: 8192 });
    const raw = JSON.parse(result.stdout);
    if (raw.task_trusted !== true || !["Ready", "Running", "Disabled", "Queued"].includes(raw.task_state)) fail("acceptance_task_untrusted");
    const base = { task_trusted: true, task_state: raw.task_state, status: "not_reported",
      task_last_result: Number.isSafeInteger(raw.task_last_result) && raw.task_last_result >= 0 && raw.task_last_result <= 0xffffffff ? raw.task_last_result : null,
      task_last_run_utc: typeof raw.task_last_run_utc === "string" && /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(raw.task_last_run_utc) && Number.isFinite(Date.parse(raw.task_last_run_utc)) ? raw.task_last_run_utc : null,
      independent_verification: false, report_source: "original_user_acceptance_task" };
    const r = raw.report;
    if (!r) return base;
    if (r.schema !== 1 || r.source !== "KTK_user_cuda_acceptance" || !ID.test(r.attempt ?? "") ||
        !["running", "passed", "failed"].includes(r.status) || typeof r.at !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(r.at) || !Number.isFinite(Date.parse(r.at))) fail("acceptance_report_untrusted");
    const value = { ...base, status: r.status, attempt: r.attempt, reported_at: r.at,
      phase: /^[a-z0-9_]{1,64}$/.test(r.phase ?? "") ? r.phase : "unknown" };
    if (r.status === "failed") return { ...value, code: /^(?:sc117|acceptance)_[a-z0-9_]{1,80}$/.test(r.code ?? "") ? r.code : "acceptance_failed", runtime_state: "unknown" };
    if (r.status !== "passed") return value;
    if (r.inference_verified !== true || r.backend !== "cuda" || r.runtime_state !== "stopped" || r.assets_sha256_verified !== 6 ||
        r.cuda_engine?.version !== "0.1.63" || !["cuda12", "cuda13"].includes(r.cuda_engine.variant) ||
        !Array.isArray(r.manual_cycles) || r.manual_cycles.length !== 2 || r.manual_cycles.some((c, i) =>
          c.cycle !== i + 1 || c.runtime_state !== "stopped" || typeof c.response !== "string" || !c.response.trim() || c.response.length > 256)) fail("acceptance_report_untrusted");
    const telemetry = raw => {
      if (!raw || typeof raw !== "object") return null;
      const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
      return { engine_version: typeof raw.engine_version === "string" && /^[0-9.]{1,24}$/.test(raw.engine_version) ? raw.engine_version : null,
        gpu_name: typeof raw.gpu_name === "string" ? raw.gpu_name.slice(0, 96) : null,
        gpu_used_mib: finite(raw.gpu_used_mib), gpu_total_mib: finite(raw.gpu_total_mib), ram_used_gib: finite(raw.ram_used_gib) };
    };
    return { ...value, inference_verified: true, backend: "cuda", runtime_state_at_report: "stopped",
      cuda_engine: { version: "0.1.63", variant: r.cuda_engine.variant }, assets_sha256_verified: 6,
      manual_cycles: r.manual_cycles.map(c => ({ cycle: c.cycle, response: c.response, runtime_state: "stopped",
        ...(c.runtime_observation ? { runtime_observation: telemetry(c.runtime_observation) } : {}) })) };
  } catch { return { task_trusted: false, task_state: "unknown", status: "unknown", independent_verification: false }; }
}
