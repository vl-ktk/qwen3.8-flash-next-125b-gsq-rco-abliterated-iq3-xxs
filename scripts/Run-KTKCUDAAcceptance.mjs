import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, open, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exclusiveUserLock } from "./Run-KTKLocalAIJob.mjs";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const invoke = promisify(execFile);
export function validateAcceptanceJob(job, now = Date.now()) {
  if (!job || Array.isArray(job) || Object.keys(job).sort().join() !== "action,attempt,created_at,expires_at,schema" ||
      job.schema !== 1 || !["cuda_manual_acceptance", "runtime_diagnostics"].includes(job.action) || !/^[a-f0-9]{32}$/.test(job.attempt ?? "") ||
      !Number.isSafeInteger(job.created_at) || !Number.isSafeInteger(job.expires_at) ||
      job.created_at > now || job.expires_at <= now || job.expires_at - job.created_at > 120000) fail("acceptance_job_invalid_or_expired");
  return job;
}

async function regular(file, max = 4096) {
  const meta = await lstat(file);
  if (!meta.isFile() || meta.isSymbolicLink() || meta.size < 1 || meta.size > max) fail("acceptance_file_untrusted");
  return readFile(file, "utf8");
}

export async function verifyAcceptanceUser(localAppData, { read = regular, invokeCommand = invoke } = {}) {
  let owner;
  // Windows PowerShell 5.1 Set-Content -Encoding UTF8 writes this existing
  // installer-owned marker with a BOM. It is encoding, never identity evidence.
  try { owner = JSON.parse((await read(path.win32.join(localAppData, "KTK", "UserUpdater", "owner.json"))).replace(/^\uFEFF/, "")); }
  catch { fail("acceptance_owner_marker_invalid"); }
  const sys = process.env.SystemRoot || "C:\\Windows";
  const ps = path.win32.join(sys, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = "$i=[Security.Principal.WindowsIdentity]::GetCurrent();$p=[Security.Principal.WindowsPrincipal]::new($i);[pscustomobject]@{sid=$i.User.Value;elevated=$p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)}|ConvertTo-Json -Compress";
  const result = await invokeCommand(ps, ["-NoProfile", "-NonInteractive", "-Command", script],
    { shell: false, windowsHide: true, timeout: 10000, maxBuffer: 4096 });
  let current;
  try { current = JSON.parse(result.stdout.replace(/^\uFEFF/, "")); }
  catch { fail("acceptance_identity_response_invalid"); }
  if (owner.schema !== 1 || owner.sid !== current.sid || current.elevated !== false ||
      ["S-1-5-18", "S-1-5-19", "S-1-5-20"].includes(current.sid)) fail("acceptance_original_limited_user_required");
}

export async function runAcceptanceJob({ platform = process.platform, localAppData = process.env.LOCALAPPDATA,
  programData = process.env.ProgramData, now = Date.now, readJob = regular,
  verifyUser = verifyAcceptanceUser, acquireLock = exclusiveUserLock, run = null,
  consume = null, report = null, verifyDirectories = null, diagnose = null } = {}) {
  if (platform !== "win32" || !localAppData || !programData || !path.win32.isAbsolute(localAppData) ||
      /\\Windows\\(?:ServiceProfiles|System32\\config\\systemprofile)/i.test(localAppData)) fail("acceptance_interactive_windows_user_required");
  const job = validateAcceptanceJob(JSON.parse(await readJob(path.win32.join(programData, "KTK", "Updater", "public", "cuda-acceptance-job.json"))), now());
  const dir = path.win32.join(localAppData, "KTK", "LocalAI");
  const checkDirectories = verifyDirectories ?? (async () => {
    for (const folder of [path.win32.join(localAppData, "KTK"), dir]) {
      const meta = await lstat(folder);
      if (!meta.isDirectory() || meta.isSymbolicLink()) fail("acceptance_directory_untrusted");
    }
  });
  await checkDirectories();
  const writeReport = report ?? (async value => {
    await checkDirectories();
    const target = path.win32.join(dir, "cuda-acceptance.json");
    const existing = await lstat(target).catch(error => error?.code === "ENOENT" ? null : fail("acceptance_file_unavailable"));
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) fail("acceptance_file_untrusted");
    const temp = target + "." + job.attempt + ".tmp";
    await writeFile(temp, JSON.stringify({ schema: 1, source: "KTK_user_cuda_acceptance", attempt: job.attempt,
      at: new Date(now()).toISOString(), ...value, action: job.action }) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temp, target);
  });
  let unlock = null;
  let phase = "verifying_original_limited_user";
  try {
    // Report bounded bootstrap failures after verifying the user's own report
    // directories. No GPU or request consumption precedes identity validation.
    await verifyUser(localAppData);
    phase = "acquiring_setup_lock";
    unlock = await acquireLock();
    phase = "consuming_approved_request";
    // Consume before any inference, even if the task subsequently crashes.
    // This task has NO logon/startup trigger and cannot replay an old request.
    if (consume) await consume(job);
    else {
      const consumed = path.win32.join(dir, "cuda-acceptance-consumed-" + job.attempt + ".json");
      const file = await open(consumed, "wx", 0o600);
      await file.writeFile(JSON.stringify({ attempt: job.attempt, at: now() }));
      await file.close();
    }
    await writeReport({ status: "running", phase: "explicit_owner_acceptance" });
    if (job.action === "runtime_diagnostics") {
      phase = "original_user_runtime_diagnostics";
      await writeReport({ status: "running", phase });
      const module = diagnose ? null : await import("./runtime/local-ai-acceptance-remote.mjs");
      const diagnostics = await (diagnose ?? module.readOriginalUserRuntimeDiagnostics)({ localAppData });
      if (diagnostics?.diagnostics_only !== true || diagnostics.model_started !== false || diagnostics.inference_tested !== false ||
          !Array.isArray(diagnostics.commands) || diagnostics.commands.length !== 3) fail("acceptance_diagnostics_unverified");
      await writeReport({ status: "diagnosed", phase, diagnostics });
      return { status: "diagnosed", attempt: job.attempt, model_started: false, inference_tested: false };
    }
    const action = run ?? (await import("./runtime/sc117-acceptance.mjs")).runSc117ManualAcceptance;
    const result = await action({ approved: true,
      onStage: value => { phase = value; return writeReport({ status: "running", phase }); } });
    if (result?.status !== "passed" || result.inference_verified !== true || result.runtime_state !== "stopped" ||
        result.backend !== "cuda" || result.assets_sha256_verified !== 6 || result.cuda_engine?.version !== "0.1.63" ||
        !["cuda12", "cuda13"].includes(result.cuda_engine.variant) || result.manual_cycles?.length !== 2 ||
        result.manual_cycles.some(c => c.runtime_state !== "stopped" || typeof c.response !== "string" || !c.response.trim())) fail("acceptance_result_unverified");
    await writeReport({ ...result, phase: "verified_and_stopped",
      manual_cycles: result.manual_cycles.map(c => ({ cycle: c.cycle, response: c.response.slice(0, 256), runtime_state: "stopped",
        ...(c.runtime_observation ? { runtime_observation: c.runtime_observation } : {}) })) });
    return { status: "passed", attempt: job.attempt, runtime_state: "stopped" };
  } catch (error) {
    const code = /^(?:acceptance|sc117)_[a-z0-9_]{1,80}$/.test(error?.code ?? "") ? error.code : "acceptance_failed";
    await writeReport({ status: "failed", phase, code, runtime_state: "unknown" });
    throw Object.assign(new Error(code), { code });
  } finally { if (unlock) await unlock(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  if (process.argv.length !== 2) fail("acceptance_arguments_denied");
  runAcceptanceJob().then(result => process.stdout.write(JSON.stringify(result) + "\n"), error => {
    process.stderr.write(JSON.stringify({ status: "failed", code: error?.code ?? "acceptance_failed" }) + "\n");
    // Exit only this dedicated task. Strata's --die-with-pid handles its own
    // runtime if startup failed before returning a verifiable identity.
    process.exit(1);
  });
}
