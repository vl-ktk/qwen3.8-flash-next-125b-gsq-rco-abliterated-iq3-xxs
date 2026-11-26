// Native adapter for the fixed demand-only original-user mobile setup task.
// Internal service configuration only: no MCP caller can select a path,
// executable, Windows identity, task name, or arbitrary script.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, rename, writeFile, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { normalizeMobileSetupEvidence, validateQueuedMobileSetupJob } from "./mobile-setup-remote.mjs";
const invoke = promisify(execFile);
const fail = code => { throw Object.assign(new Error(code), { code }); };

// Use a fixed query and bounded JSON output. The user report is only
// original-user evidence. Never return the SID, executable path, task
// arguments, directory names or raw error strings to an MCP caller.
export const mobileSetupInspectionScript = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$WarningPreference='SilentlyContinue'
function Get-TaskSid($task) {
  $sid=[string]$task.Principal.UserId
  if ($sid -notmatch '^S-1-') { $sid=([Security.Principal.NTAccount]::new($sid)).Translate([Security.Principal.SecurityIdentifier]).Value }
  return $sid
}
function Assert-Directory([string]$p) {
  $i=Get-Item -LiteralPath $p -Force -ErrorAction Stop
  if (-not $i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'untrusted_directory' }
}
function Assert-File([string]$p,[long]$limit) {
  $i=Get-Item -LiteralPath $p -Force -ErrorAction Stop
  if ($i.PSIsContainer -or $i.Length -lt 1 -or $i.Length -gt $limit -or
      ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'untrusted_file' }
}
function Assert-Protected([string]$p) {
  $trusted=@('S-1-5-18','S-1-5-32-544')
  $writeMask=[long]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership)
  $acl=Get-Acl -LiteralPath $p -ErrorAction Stop
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin $trusted) { throw 'untrusted_job_owner' }
  foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $writeMask) -ne 0) -and $ace.IdentityReference.Value -cnotin $trusted) { throw 'untrusted_job_acl' }
  }
}
function Read-FixedJson([string]$directory,[string]$name,[int]$limit,[bool]$protected) {
  # Only a successful enumeration can mean absence. Access denied, a broken
  # reparse point, malformed JSON or an oversized file is an inspection error.
  $found=@(Get-ChildItem -LiteralPath $directory -Force -ErrorAction Stop | Where-Object { $_.Name -ieq $name })
  if ($found.Count -eq 0) { return $null }
  if ($found.Count -ne 1) { throw 'ambiguous_file' }
  $p=Join-Path $directory $name
  Assert-File $p $limit
  if ($protected) { Assert-Protected $p }
  return (Get-Content -LiteralPath $p -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop)
}
try {
  $tasks=@(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop)
  $owners=@($tasks | Where-Object { $_.TaskName -ceq 'KTKQwenUserUpdater' })
  $mobile=@($tasks | Where-Object { $_.TaskName -ceq 'KTKQwenMobileSetup' })
  if ($owners.Count -ne 1 -or $mobile.Count -ne 1) { throw 'task_missing' }
  $u=$owners[0]; $t=$mobile[0]
  if (@($u.Actions).Count -ne 1 -or @($t.Actions).Count -ne 1 -or
      $u.Principal.LogonType -ne 'Interactive' -or $u.Principal.RunLevel -ne 'Limited' -or
      $t.Principal.LogonType -ne 'Interactive' -or $t.Principal.RunLevel -ne 'Limited' -or
      @($t.Triggers | Where-Object { $null -ne $_ }).Count -ne 0 -or
      -not $t.Settings.Enabled -or -not $t.Settings.AllowDemandStart -or $t.Settings.StartWhenAvailable -or
      [string]$t.Settings.ExecutionTimeLimit -cne 'PT5M' -or
      [string]$t.Settings.MultipleInstances -notin @('IgnoreNew','2') -or [int]$t.Settings.RestartCount -ne 0) { throw 'task_untrusted' }
  $sid=Get-TaskSid $u
  if ($sid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or (Get-TaskSid $t) -cne $sid) { throw 'owner_untrusted' }
  $node=[string]$u.Actions[0].Execute
  if ($node -cnotmatch '(?i)^[CD]:\\.+\\AppData\\Local\\KTK\\UserUpdater\\bin\\node\.exe$' -or
      [IO.Path]::GetFullPath($node) -cne $node) { throw 'node_untrusted' }
  $root=Split-Path (Split-Path $node -Parent) -Parent
  $ktk=Split-Path $root -Parent
  $local=Split-Path $ktk -Parent
  $reportDir=Join-Path $ktk 'LocalAI'
  if ([string]$u.Actions[0].Arguments -cne ('"'+(Join-Path $root 'Run-KTKUserUpdate.mjs')+'"') -or
      [string]$t.Actions[0].Execute -cne $node -or
      [string]$t.Actions[0].Arguments -cne ('"'+(Join-Path $root 'Run-KTKMobileSetup.mjs')+'"') -or
      [string]$u.Actions[0].WorkingDirectory -cne $root -or [string]$t.Actions[0].WorkingDirectory -cne $root) { throw 'action_untrusted' }
  # Check each existing ancestor rather than following a junction in an
  # otherwise plausible AppData path.
  $dir=$root
  while ($dir) {
    Assert-Directory $dir
    $parent=Split-Path $dir -Parent
    if (-not $parent -or $parent -eq $dir) { break }
    $dir=$parent
  }
  foreach ($dir in @((Join-Path $root 'bin'),(Join-Path $root 'runtime'),$reportDir)) { Assert-Directory $dir }
  Assert-File $node 134217728
  foreach ($n in @('Run-KTKUserUpdate.mjs','Run-KTKMobileSetup.mjs','Run-KTKCUDAAcceptance.mjs','Run-KTKLocalAIJob.mjs')) {
    Assert-File (Join-Path $root $n) 1048576
  }
  Assert-File (Join-Path $root 'owner.json') 4096
  $owner=Get-Content -LiteralPath (Join-Path $root 'owner.json') -Raw | ConvertFrom-Json
  if ($owner.schema -ne 1 -or [string]$owner.sid -cne $sid) { throw 'owner_marker_untrusted' }
  $data=Join-Path $env:ProgramData 'KTK\Updater'
  $public=Join-Path $data 'public'
  foreach ($dir in @((Split-Path $data -Parent),$data,$public)) { Assert-Directory $dir; Assert-Protected $dir }
  $job=Read-FixedJson $public 'mobile-setup-job.json' 2048 $true
  $report=Read-FixedJson $reportDir 'mobile-setup-result.json' 4096 $false
  $out=[ordered]@{ task_trusted=$true; task_state=[string]$t.State; job=$job; report=$report }
  # Read only bounded scheduler execution metadata for this already verified task.
  # A missing scheduler result does not invalidate otherwise trusted job evidence.
  try {
    $info=Get-ScheduledTaskInfo -TaskName 'KTKQwenMobileSetup' -TaskPath '\' -ErrorAction Stop
    $last=[long]$info.LastTaskResult
    if ($last -lt 0 -and $last -ge -2147483648) { $last+=4294967296 }
    $lastRun=[datetime]$info.LastRunTime
    if ($last -ge 0 -and $last -le 4294967295 -and $lastRun.Year -ge 2000) {
      $out.task_last_result=$last
      $out.task_last_run_utc=$lastRun.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ',[Globalization.CultureInfo]::InvariantCulture)
    }
  } catch {}
  $json=$out | ConvertTo-Json -Depth 5 -Compress
  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
} catch {
  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"task_trusted":false}'))
}
`;

const psPath = () => path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export async function inspectKtkMobileSetupTask({ platform = process.platform, invokeCommand = invoke } = {}) {
  if (platform !== "win32") return null;
  try {
    const response = await invokeCommand(psPath(), ["-NoProfile", "-NonInteractive", "-EncodedCommand",
      Buffer.from(mobileSetupInspectionScript, "utf16le").toString("base64")],
      { shell: false, windowsHide: true, timeout: 20000, maxBuffer: 16384 });
    const encoded = String(response.stdout ?? "").replace(/^\uFEFF/, "").trim();
    if (!encoded || encoded.length > 16384 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded || bytes.length > 12288) return null;
    const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (raw?.task_trusted !== true) return null;
    // The controller projects all fields before returning any public result.
    return { task_trusted: true, task_state: raw.task_state, job: raw.job, report: raw.report,
      ...(Number.isSafeInteger(raw.task_last_result) && raw.task_last_result >= 0 && raw.task_last_result <= 0xffffffff &&
        typeof raw.task_last_run_utc === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw.task_last_run_utc) &&
        Number.isFinite(Date.parse(raw.task_last_run_utc)) ? { task_last_result: raw.task_last_result, task_last_run_utc: raw.task_last_run_utc } : {}) };
  } catch { return null; }
}

export async function queueKtkMobileSetupJob(job, {
  dataRoot, platform = process.platform, now = Date.now,
  inspect = inspectKtkMobileSetupTask, invokeCommand = invoke,
  stat = lstat, write = writeFile, move = rename, removeTemp = unlink,
} = {}) {
  if (platform !== "win32" || typeof dataRoot !== "string" || !path.isAbsolute(dataRoot))
    fail("mobile_setup_queue_not_configured");
  validateQueuedMobileSetupJob(job, now());
  const state = normalizeMobileSetupEvidence(await inspect(), now());
  if (!state.task_trusted || state.task_state !== "Ready" || state.pending !== false)
    fail("mobile_setup_task_untrusted_or_busy");
  const publicDir = path.join(dataRoot, "public");
  // Directory ACLs and job ownership were verified by the native inspector;
  // reject any reparse point before the fixed atomic write.
  for (const dir of [dataRoot, publicDir]) {
    const meta = await stat(dir).catch(() => null);
    if (!meta?.isDirectory() || meta.isSymbolicLink()) fail("mobile_setup_directory_untrusted");
  }
  const target = path.join(publicDir, "mobile-setup-job.json");
  const previous = await stat(target).catch(error => {
    if (error?.code === "ENOENT") return null;
    fail("mobile_setup_job_unavailable");
  });
  if (previous && (!previous.isFile() || previous.isSymbolicLink() || previous.size < 1 || previous.size > 2048))
    fail("mobile_setup_job_untrusted");
  const current = validateQueuedMobileSetupJob(job, now());
  const temp = path.join(publicDir, "mobile-setup-" + randomBytes(16).toString("hex") + ".tmp");
  await write(temp, JSON.stringify(current), { flag: "wx", mode: 0o600 });
  try { await move(temp, target); }
  catch {
    await removeTemp(temp).catch(() => {});
    fail("mobile_setup_job_write_failed");
  }
  // Verify the published attempt and unchanged demand-only task before
  // requesting launch. Failed launch leaves a bounded expiring job, not
  // an automatic logon task or an invented completion receipt.
  const raw = await inspect();
  const published = normalizeMobileSetupEvidence(raw, now());
  if (!published.task_trusted || published.task_state !== "Ready" ||
      published.status !== "queued_or_awaiting_start" ||
      published.attempt !== current.attempt || published.action !== current.action ||
      raw?.job?.created_at !== current.created_at || raw?.job?.expires_at !== current.expires_at)
    fail("mobile_setup_published_job_unverified");
  validateQueuedMobileSetupJob(current, now());
  const exe = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "schtasks.exe");
  try {
    await invokeCommand(exe, ["/run", "/tn", "KTKQwenMobileSetup"],
      { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 4096 });
  } catch { fail("mobile_setup_task_start_failed"); }
  return { status: "queued" };
}
