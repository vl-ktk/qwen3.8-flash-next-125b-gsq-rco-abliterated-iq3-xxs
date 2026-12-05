// Dedicated demand-only original-user mobile setup runner.
// No GPU, network sync, arbitrary command, path or credential input.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, open, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyAcceptanceUser } from "./Run-KTKCUDAAcceptance.mjs";
import { exclusiveUserLock } from "./Run-KTKLocalAIJob.mjs";

const invoke = promisify(execFile);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const ACTIONS = Object.freeze(["inspect_key", "provision_key", "start_listener", "pairing_prepare", "pairing_import"]);

 // Distinct fixed process exit codes let Task Scheduler report pre-receipt
 // failures without exposing PowerShell output, identity, paths or keys.
export const MOBILE_SETUP_EXIT_CODES = Object.freeze({
  mobile_setup_interactive_user_required: 20,
  mobile_setup_user_verification_failed: 21,
  mobile_setup_job_read_failed: 22,
  mobile_setup_job_untrusted: 23,
  mobile_setup_job_invalid_or_expired: 24,
  mobile_setup_directory_untrusted: 25,
  mobile_setup_lock_failed: 26,
  mobile_setup_consume_failed: 27,
  mobile_setup_fixed_script_failed: 28,
  mobile_setup_response_invalid: 29,
  mobile_setup_report_failed: 30,
  mobile_setup_action_denied: 31,
  mobile_setup_pairing_invalid: 32,
  mobile_setup_unlock_failed: 33,
  mobile_setup_ancestor_acl_failed: 40,
  mobile_setup_package_acl_failed: 41,
  mobile_setup_manifest_failed: 42,
  mobile_setup_package_verify_failed: 43,
  mobile_setup_key_verify_failed: 44,
  mobile_setup_key_state_invalid: 45,
  mobile_setup_action_failed: 46,
  mobile_setup_existing_key_refused: 47,
  mobile_setup_listener_configuration_failed: 48,
  mobile_setup_listener_start_failed: 49,
});
export function classifyMobileSetupExit(error) {
  return Object.hasOwn(MOBILE_SETUP_EXIT_CODES, error?.code) ? MOBILE_SETUP_EXIT_CODES[error.code] : 1;
}
async function fixedStage(fn, code, preserve = []) {
  try { return await fn(); }
  catch (error) { if (preserve.includes(error?.code)) throw error; fail(code); }
}

const validEnvelope = v => v != null && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).sort().join() === "ciphertext,pairing_id" &&
  typeof v.pairing_id === "string" && /^[a-f0-9]{48}$/.test(v.pairing_id) &&
  typeof v.ciphertext === "string" && /^[A-Za-z0-9_-]{512}$/.test(v.ciphertext);
const validPublicPair = v => v != null && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).sort().join() === "e,n,pairing_id" &&
  typeof v.pairing_id === "string" && /^[a-f0-9]{48}$/.test(v.pairing_id) &&
  typeof v.n === "string" && /^[A-Za-z0-9_-]{512}$/.test(v.n) && v.e === "AQAB";
export function validateMobileSetupJob(job, now = Date.now()) {
  if (!job || typeof job !== "object" || Array.isArray(job) ||
      Object.keys(job).sort().join() !== (job.action === "pairing_import" ? "action,attempt,created_at,expires_at,pairing,schema" : "action,attempt,created_at,expires_at,schema") ||
      (job.action === "pairing_import" && !validEnvelope(job.pairing)) ||
      job.schema !== 1 || !ACTIONS.includes(job.action) ||
      typeof job.attempt !== "string" || !/^[a-f0-9]{32}$/.test(job.attempt) ||
      !Number.isSafeInteger(job.created_at) || !Number.isSafeInteger(job.expires_at) ||
      job.created_at > now || job.expires_at <= now || job.expires_at <= job.created_at ||
      job.expires_at - job.created_at > 120000) fail("mobile_setup_job_invalid_or_expired");
  return job;
}
const psPath = () => path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
async function runPs(script, invokeCommand, timeout, pairing = null, fixedAction = false) {
  let result;
  try {
    result = await invokeCommand(psPath(), ["-NoProfile", "-NonInteractive",
      ...(fixedAction ? ["-ExecutionPolicy", "RemoteSigned"] : []), "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64")], {
      shell: false, windowsHide: true, timeout, maxBuffer: 8192,
      env: { ...process.env, KTK_MOBILE_PAIRING_ENVELOPE: pairing ? JSON.stringify(pairing) : "" },
    });
  } catch (error) {
    if (fixedAction && Number.isInteger(error?.code) && error.code >= 40 && error.code <= 49) {
      fail(Object.keys(MOBILE_SETUP_EXIT_CODES).find(name => MOBILE_SETUP_EXIT_CODES[name] === error.code));
    }
    fail("mobile_setup_fixed_script_failed");
  }
  if (typeof result.stdout !== "string") fail("mobile_setup_response_invalid");
  return result.stdout.replace(/^\uFEFF/, "").trim();
}
// The request is not trusted merely because its name is correct. Validate
// protected updater ownership and reject write permission for any other SID.
const READ_JOB = `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$root=Join-Path $env:ProgramData 'KTK\\Updater'
$public=Join-Path $root 'public'
$file=Join-Path $public 'mobile-setup-job.json'
$trusted=@('S-1-5-18','S-1-5-32-544')
$writeMask=[long]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership)
foreach ($p in @((Split-Path $root -Parent),$root,$public,$file)) {
  $i=Get-Item -LiteralPath $p -Force -ErrorAction Stop
  if (($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'untrusted_job_path' }
  if ($p -ceq $file) {
    if ($i.PSIsContainer -or $i.Length -lt 1 -or $i.Length -gt 2048) { throw 'untrusted_job_file' }
  } elseif (-not $i.PSIsContainer) { throw 'untrusted_job_directory' }
  $acl=Get-Acl -LiteralPath $p -ErrorAction Stop
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin $trusted) { throw 'untrusted_job_owner' }
  foreach ($ace in $acl.Access) {
    if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $writeMask) -ne 0)) {
      $sid=$ace.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
      if ($sid -cnotin $trusted) { throw 'untrusted_job_acl' }
    }
  }
}
[Convert]::ToBase64String([IO.File]::ReadAllBytes($file))
`;
export async function readProtectedMobileSetupJob({ invokeCommand = invoke } = {}) {
  const raw = await runPs(READ_JOB, invokeCommand, 15000);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length > 2732) fail("mobile_setup_job_untrusted");
  const decoded = Buffer.from(raw, "base64");
  if (decoded.toString("base64") !== raw || decoded.length > 2048) fail("mobile_setup_job_untrusted");
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded)); }
  catch { fail("mobile_setup_job_untrusted"); }
}
const VERIFY_PACKAGE = `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$root=Join-Path $env:ProgramData 'KTK\\Updater\\public\\release-0.18.78'
$trusted=@('S-1-5-18','S-1-5-32-544')
$writeMask=[long]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership)
function Assert-MobilePackageItem([string]$p) {
    $i=Get-Item -LiteralPath $p -Force -ErrorAction Stop
    if (($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'untrusted_package_link' }
    $acl=Get-Acl -LiteralPath $p -ErrorAction Stop
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin $trusted) { throw 'untrusted_package_owner' }
    foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $writeMask) -ne 0) -and $ace.IdentityReference.Value -cnotin $trusted) { throw 'untrusted_package_acl' }
    }
}
function Assert-MobilePackageTree([string]$p) {
    Assert-MobilePackageItem $p
    foreach ($child in (Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop)) {
        Assert-MobilePackageItem $child.FullName
        if ($child.PSIsContainer) { Assert-MobilePackageTree $child.FullName }
    }
}
$ktkMobileStage=40
foreach ($p in @((Join-Path $env:ProgramData 'KTK'),(Join-Path $env:ProgramData 'KTK\\Updater'),(Split-Path $root -Parent))) {
    Assert-MobilePackageItem $p
}
$ktkMobileStage=41
Assert-MobilePackageTree $root
$ktkMobileStage=42
$manifest=Get-Content -LiteralPath (Join-Path $root 'MANIFEST.json') -Raw | ConvertFrom-Json
if ($manifest.schema -ne 1 -or $manifest.package_version -cne '0.18.78' -or $manifest.target -cne 'windows-x64') { throw 'mobile_package_version_invalid' }
$ktkMobileStage=43
& (Join-Path $root 'Verify-KTKPackage.ps1') | Out-Null
$ktkMobileStage=44
$key= & (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly
$ktkMobileStage=45
if ($key -cne 'KTK_MOBILE_KEY_ABSENT' -and $key -cne 'KTK_MOBILE_KEY_VERIFIED') { throw 'key_unverified' }
`;
const FIXED = Object.freeze({
  inspect_key: VERIFY_PACKAGE + "\nWrite-Output $key",
  provision_key: VERIFY_PACKAGE + `
$ktkMobileStage=46
if ($key -ceq 'KTK_MOBILE_KEY_ABSENT') {
  & (Join-Path $root 'Provision-KTKMobileKey.ps1') -Create | Out-Null
  $key= & (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly
}
if ($key -cne 'KTK_MOBILE_KEY_VERIFIED') { throw 'key_unverified' }
Write-Output 'KTK_MOBILE_KEY_VERIFIED'
`,
  pairing_prepare: VERIFY_PACKAGE + `
$ktkMobileStage=47
if ($key -cne 'KTK_MOBILE_KEY_ABSENT') { throw 'mobile_pairing_existing_key_not_overwritten' }
$ktkMobileStage=46
& (Join-Path $root 'Sync-KTKMobileKey.ps1') -PreparePairing
`,
  pairing_import: VERIFY_PACKAGE + `
$ktkMobileStage=47
if ($key -cne 'KTK_MOBILE_KEY_ABSENT') { throw 'mobile_pairing_existing_key_not_overwritten' }
$ktkMobileStage=46
$pair = $env:KTK_MOBILE_PAIRING_ENVELOPE | ConvertFrom-Json
& (Join-Path $root 'Sync-KTKMobileKey.ps1') -ImportPairing -PairingId $pair.pairing_id -Ciphertext $pair.ciphertext
`,
  start_listener: VERIFY_PACKAGE + `
if ($key -cne 'KTK_MOBILE_KEY_VERIFIED') { throw 'key_unverified' }
$ktkMobileStage=48
& (Join-Path $root 'Configure-KTKMobileStartup.ps1') -CheckOnly | Out-Null
$ktkMobileStage=49
& (Join-Path $root 'Configure-KTKMobileStartup.ps1') -Register -Start | Out-Null
Write-Output 'KTK_MOBILE_LISTENER_START_REQUESTED'
`,
});
export async function runFixedMobileSetupAction(action, { invokeCommand = invoke, pairing = null } = {}) {
  if (!Object.hasOwn(FIXED, action)) fail("mobile_setup_action_denied");
  if (action === "pairing_import" ? !validEnvelope(pairing) : pairing !== null) fail("mobile_setup_pairing_invalid");
  const script = "$ktkMobileStage=40\ntry {\n" + FIXED[action] + "\n} catch { exit $ktkMobileStage }";
  const marker = await runPs(script, invokeCommand, 90000, pairing, true);
  if (action === "pairing_prepare") {
    let pub;
    try { pub = JSON.parse(marker); } catch { fail("mobile_setup_response_invalid"); }
    if (!validPublicPair(pub)) fail("mobile_setup_response_invalid");
    return pub;
  }
  const allowed = action === "inspect_key" ? ["KTK_MOBILE_KEY_ABSENT", "KTK_MOBILE_KEY_VERIFIED"] :
    action === "provision_key" ? ["KTK_MOBILE_KEY_VERIFIED"] : action === "pairing_import" ? ["KTK_MOBILE_PAIRING_IMPORTED"] : ["KTK_MOBILE_LISTENER_START_REQUESTED"];
  if (!allowed.includes(marker)) fail("mobile_setup_response_invalid");
  return marker;
}
export async function runMobileSetupJob({
  platform = process.platform, arch = process.arch, localAppData = process.env.LOCALAPPDATA,
  now = Date.now, verifyUser = verifyAcceptanceUser, readJob = readProtectedMobileSetupJob,
  acquireLock = exclusiveUserLock, inspect = lstat, consume = null, report = null,
  run = runFixedMobileSetupAction,
} = {}) {
  if (platform !== "win32" || arch !== "x64" || typeof localAppData !== "string" ||
      !path.win32.isAbsolute(localAppData) ||
      /\\Windows\\(?:ServiceProfiles|System32\\config\\systemprofile)/i.test(localAppData))
    fail("mobile_setup_interactive_user_required");
  await fixedStage(() => verifyUser(localAppData), "mobile_setup_user_verification_failed");
  const job = validateMobileSetupJob(await fixedStage(() => readJob(), "mobile_setup_job_read_failed", ["mobile_setup_job_untrusted"]), now());
  const dir = path.win32.join(localAppData, "KTK", "LocalAI");
  const checkDirectories = async () => {
    for (const folder of [localAppData, path.win32.join(localAppData, "KTK"), dir]) {
      const meta = await inspect(folder);
      if (!meta.isDirectory() || meta.isSymbolicLink()) fail("mobile_setup_directory_untrusted");
    }
  };
  await fixedStage(checkDirectories, "mobile_setup_directory_untrusted");
  const save = report ?? (async value => {
    await checkDirectories();
    const target = path.win32.join(dir, "mobile-setup-result.json");
    const existing = await inspect(target).catch(error => error?.code === "ENOENT" ? null : fail("mobile_setup_report_unavailable"));
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) fail("mobile_setup_report_untrusted");
    const temp = target + "." + job.attempt + ".tmp";
    await writeFile(temp, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temp, target);
  });
  const unlock = await fixedStage(acquireLock, "mobile_setup_lock_failed");
  try {
    // Recheck expiry under the lock. Consume before any key or task mutation.
    validateMobileSetupJob(job, now());
    await fixedStage(async () => {
      if (consume) await consume(job);
      else {
        const file = await open(path.win32.join(dir, "mobile-setup-consumed-" + job.attempt + ".json"), "wx", 0o600);
        try { await file.writeFile(JSON.stringify({ attempt: job.attempt, at: now() })); }
        finally { await file.close(); }
      }
    }, "mobile_setup_consume_failed");
    const result = job.action === "pairing_import" ? await run(job.action, { pairing: job.pairing }) : await run(job.action);
    const allowed = job.action === "inspect_key" ? ["KTK_MOBILE_KEY_ABSENT", "KTK_MOBILE_KEY_VERIFIED"] :
      job.action === "provision_key" ? ["KTK_MOBILE_KEY_VERIFIED"] : job.action === "pairing_import" ? ["KTK_MOBILE_PAIRING_IMPORTED"] : ["KTK_MOBILE_LISTENER_START_REQUESTED"];
    if (job.action === "pairing_prepare" ? !validPublicPair(result) : !allowed.includes(result)) fail("mobile_setup_response_invalid");
    const receipt = { schema: 1, source: "KTK_user_mobile_setup", attempt: job.attempt, action: job.action,
      at: new Date(now()).toISOString(), status: "completed",
      key_state: result === "KTK_MOBILE_KEY_ABSENT" || job.action === "pairing_prepare" ? "absent" : "verified",
      listener_state: job.action === "start_listener" ? "start_requested" : "not_checked",
      model_started: false, inference_tested: false, key_sync: "not_checked",
      ...(job.action === "pairing_prepare" ? { pairing: result } : job.action === "pairing_import" ? { pairing_imported: true } : {}) };
    await fixedStage(() => save(receipt), "mobile_setup_report_failed");
    return receipt;
  } finally { await fixedStage(unlock, "mobile_setup_unlock_failed"); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  if (process.argv.length !== 2) fail("mobile_setup_arguments_denied");
  runMobileSetupJob().then(value => process.stdout.write(JSON.stringify(value) + "\n"), error => {
    // Never forward PowerShell stdout/stderr, a key or filesystem paths.
    process.stderr.write('{"status":"failed","code":"mobile_setup_failed"}\n');
    process.exitCode = classifyMobileSetupExit(error);
  });
}
