import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createOriginVerifier } from "./origin-auth.mjs";
import { validateUpdateOffer, signUpdateRequest, createUpdaterServer, callLocalUpdater, downloadVerifiedRelease, applyVerifiedRelease, classifyUpdateFailure, runFixedUserTask, createMaintenanceEnvironment } from "./remote-update.mjs";
import { createKtkStageAdapter } from "./pc-updater-staging.mjs";

const spawn = promisify(execFile);

const key = randomBytes(32).toString("base64url");
const bytes = Buffer.from("signed trusted release fixture");
const offer = { version: "0.18.6", url: "https://github.com/vl-ktk/repo/releases/download/v0.18.6/payload.zip", sha256: createHash("sha256").update(bytes).digest("hex") };

test("remote upgrade offers reject arbitrary commands, paths, hosts and malformed hashes", () => {
  assert.deepEqual(validateUpdateOffer(offer), offer);
  for (const candidate of [
    { ...offer, command: "powershell.exe" }, { ...offer, path: "C:\\Windows" },
    { ...offer, version: "0.18.5;shutdown" }, { ...offer, sha256: "0".repeat(63) },
    { ...offer, url: "http://github.com/payload" }, { ...offer, url: "https://evil.example/payload" },
    { ...offer, url: "https://attacker:password@github.com/payload" },
    { ...offer, url: "file:///C:/payload.zip" },
  ]) assert.throws(() => validateUpdateOffer(candidate));
});

test("local HMAC verifier binds method, route, body and single-use nonce", () => {
  const verify = createOriginVerifier(key);
  const body = JSON.stringify(offer);
  const headers = signUpdateRequest(key, "POST", "/v1/update", body);
  assert.equal(verify(headers, "POST", "/v1/update", body), true);
  assert.equal(verify(headers, "POST", "/v1/update", body), false);
  assert.equal(verify(signUpdateRequest(key, "POST", "/v1/update", body), "POST", "/v1/status", body), false);
  assert.equal(verify(signUpdateRequest(key, "POST", "/v1/update", body), "POST", "/v1/update", "tampered"), false);
});

test("remote updater accepts only authenticated localhost offers and exposes bounded status", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-remote-updater-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let calls = 0;
  let finished;
  const gate = new Promise(resolve => { finished = resolve; });
  const server = createUpdaterServer({ keyText: key, port: 0, dataRoot: dir, updaterRoot: dir,
    apply: async input => { calls++; assert.deepEqual(input, offer); await gate; return { status: "updated" }; } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(base + "/v1/status")).status, 403);
  assert.equal((await fetch(base + "/v1/update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(offer) })).status, 403);
  assert.deepEqual(await callLocalUpdater("update", offer, { keyText: key, port }), { status: "accepted", version: offer.version });
  assert.equal(calls, 1);
  assert.equal((await callLocalUpdater("status", null, { keyText: key, port })).status, "running");
  assert.equal((await callLocalUpdater("update", offer, { keyText: key, port }).catch(e => e.code)), "updater_unavailable");
  finished();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await callLocalUpdater("status", null, { keyText: key, port })).status, "updated");
  assert.equal(JSON.parse(await readFile(path.join(dir, "status.json"), "utf8")).status, "updated");
});

test("unified status waits for the user task and recognizes verified completion", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-updater-user-status-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createUpdaterServer({ keyText: key, dataRoot: dir, updaterRoot: dir,
    initialStatus: { status: "user_pending", version: "0.18.7", started_at: new Date(Date.now() - 10000).toISOString() },
    checkUser: async () => ({ state: "Ready", last_result: 0, last_run: new Date().toISOString() }),
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const status = await callLocalUpdater("status", null, { keyText: key, port: server.address().port });
  assert.equal(status.status, "updated");
  assert.equal(status.version, "0.18.7");
});

test("a failed user phase can be retried only through authenticated fixed resume", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-updater-user-resume-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let calls = 0;
  const server = createUpdaterServer({ keyText: key, dataRoot: dir, updaterRoot: dir,
    initialStatus: { status: "user_failed", version: "0.18.7" },
    resumeUser: async () => { calls++; return { status: "queued" }; },
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/resume`, { method: "POST" })).status, 403);
  assert.equal((await callLocalUpdater("resume", null, { keyText: key, port })).status, "queued");
  assert.equal(calls, 1);
  assert.equal((await callLocalUpdater("status", null, { keyText: key, port })).status, "user_pending");
});

test("resume rotates the fixed user job attempt, never runs caller-chosen commands", async () => {
  const initial = { schema: 1, version: "0.18.7", attempt: "b".repeat(32), manifest_sha256: "a".repeat(64) };
  const wrote = [];
  const calls = [];
  const result = await runFixedUserTask({ read: async () => JSON.stringify(initial), write: async (file, body) => wrote.push({ file, job: JSON.parse(body) }),
    invoke: async (exe, args, options) => { calls.push({ exe, args, options }); return { stdout: "ok" }; },
  });
  assert.equal(result.status, "queued");
  assert.match(wrote[0].file, /\\KTK\\Updater\\public\\job\.json$/);
  assert.notEqual(wrote[0].job.attempt, initial.attempt);
  assert.deepEqual(calls[0].args, ["/run", "/tn", "KTKQwenUserUpdater"]);
  assert.equal(calls[0].options.shell, false);
});

test("release fetch hashes actual bytes, rejects redirects and size mismatch", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-release-stream-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fetcher = async () => new Response(bytes, { status: 200 });
  assert.equal(await downloadVerifiedRelease(offer, path.join(dir, "valid.zip"), { fetcher }), bytes.length);
  assert.deepEqual(await readFile(path.join(dir, "valid.zip")), bytes);
  await assert.rejects(() => downloadVerifiedRelease({ ...offer, sha256: "f".repeat(64) }, path.join(dir, "bad.zip"), { fetcher }), /update_checksum_mismatch/);
  await assert.rejects(() => downloadVerifiedRelease(offer, path.join(dir, "limit.zip"), { fetcher, maxBytes: 2 }), /update_too_large/);
  await assert.rejects(() => downloadVerifiedRelease(offer, path.join(dir, "redirect.zip"), { fetcher: async () => new Response(null, { status: 302, headers: { location: "https://evil.example/installer" } }) }), /update_source_denied/);
  let calls = 0;
  const officialGithubRelease = await downloadVerifiedRelease(offer, path.join(dir, "github-release.zip"), {
    fetcher: async url => {
      calls++;
      if (calls === 1) {
        assert.equal(url, offer.url);
        return new Response(null, { status: 302, headers: { location: "https://release-assets.githubusercontent.com/github-production-release-asset-fixture" } });
      }
      assert.match(url, /^https:\/\/release-assets\.githubusercontent\.com\//);
      return new Response(bytes, { status: 200 });
    },
  });
  assert.equal(officialGithubRelease, bytes.length);
  assert.equal(calls, 2);
});

test("privileged updater runs only its bundled fixed PS script with fixed argument flags", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-updater-run-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const updated = await applyVerifiedRelease(offer, { updaterRoot: dir, dataRoot: dir,
    download: async () => bytes.length,
    invoke: async (exe, args, options) => { calls.push({ exe, args, options }); return { stdout: "KTK_MCP_UPDATE_ONLY\n" }; },
  });
  assert.equal(updated.status, "updated");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(0, 5), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
  assert.equal(calls[0].args[5], path.join(dir, "Run-KTKRemoteUpdate.ps1"));
  assert.equal(calls[0].args.at(-2), "-Version");
  assert.equal(calls[0].args.at(-1), offer.version);
  assert.equal(calls[0].options.shell, false);
  assert.deepEqual(calls[0].options.env, createMaintenanceEnvironment());
});

test("live SYSTEM updater marks its private staging with an authenticated ownership receipt and cleans only this attempt", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-updater-staging-marker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keyText = randomBytes(32).toString("base64url");
  let marked = false;
  const status = await applyVerifiedRelease(offer, { updaterRoot: dir, dataRoot: dir, stageOwnerKey: keyText,
    download: async (_offer, dest) => {
      const staged = path.dirname(dest);
      assert.match(path.basename(staged), /^update-[A-Za-z0-9]{6}$/);
      const owner = JSON.parse(await readFile(path.join(staged, "ktk-stage-owner.json"), "utf8"));
      assert.equal(owner.owner, "KTKQwenUpdater");
      const inspector = createKtkStageAdapter({ dataRoot: dir, keyText });
      assert.equal((await inspector.inspect(path.basename(staged))).signature, owner.signature);
      marked = true;
      return bytes.length;
    },
    invoke: async () => ({ stdout: "KTK_MCP_UPDATE_ONLY\n" }),
  });
  assert.equal(status.status, "updated");
  assert.equal(marked, true);
  assert.deepEqual((await readdir(dir)).filter(name => name.startsWith("update-")), []);
});

test("SYSTEM maintenance environment restores trusted Windows native command lookup", async () => {
  const environment = createMaintenanceEnvironment({
    SystemRoot: "C:\\Windows", ProgramFiles: "C:\\Program Files", ProgramData: "C:\\ProgramData", Path: "C:\\untrusted",
  });
  assert.deepEqual(environment, {
    SystemRoot: "C:\\Windows", ProgramFiles: "C:\\Program Files", ProgramData: "C:\\ProgramData",
    Path: "C:\\Windows\\System32;C:\\Windows", PATHEXT: ".COM;.EXE;.BAT;.CMD",
  });
  if (process.platform !== "win32") return;
  const native = path.win32.join(environment.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = await spawn(native, ["-NoProfile", "-NonInteractive", "-Command",
    "Get-Command sc.exe,icacls.exe,schtasks.exe -CommandType Application -ErrorAction Stop | Out-Null"],
  { env: environment, windowsHide: true, timeout: 30000 });
  assert.equal(result.stderr, "");
});

test("local AI is only queued for a separately opted-in owner", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-updater-opt-in-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queued = await applyVerifiedRelease(offer, { updaterRoot: dir, dataRoot: dir,
    download: async () => bytes.length,
    invoke: async () => ({ stdout: "KTK_USER_UPDATE_QUEUED\n" }),
  });
  assert.equal(queued.status, "user_pending");
  await assert.rejects(applyVerifiedRelease(offer, { updaterRoot: dir, dataRoot: dir,
    download: async () => bytes.length,
    invoke: async () => ({ stdout: "unexpected outcome" }),
  }), /update_completion_unconfirmed/);
});

test("privileged errors have bounded stage codes and explicit rollback status, never raw logs", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-updater-errors-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rootCause = new Error("raw C:\\secret\\path user credentials");
  rootCause.stderr = "powershell exception\r\nKTK_UPDATE_FAILURE:maintenance:tunnel_health_failed\r\n";
  rootCause.stdout = "Original files restored\r\nKTK_RECOVERY_LOCKED:mcp_selftest_failed\r\n";
  assert.deepEqual(classifyUpdateFailure(rootCause), { code: "maintenance_tunnel_health_failed", recovery: "locked" });
  rootCause.stderr += "KTK_UPDATE_CONTEXT:maintain:278:methodinvocationexception\r\n";
  assert.deepEqual(classifyUpdateFailure(rootCause), { code: "maintenance_tunnel_health_failed", recovery: "locked",
    diagnostic: { script: "maintain", line: 278, type: "methodinvocationexception" } });
  assert.deepEqual(classifyUpdateFailure({ stderr: "KTK_UPDATE_FAILURE:maintenance:powershell_exception\nKTK_UPDATE_CONTEXT:unknown:0:exception\n" }),
    { code: "maintenance_powershell_exception", recovery: "unknown", diagnostic: { script: "unknown", line: 0, type: "exception" } });
  assert.deepEqual(classifyUpdateFailure({ stderr: "KTK_UPDATE_FAILURE:maintenance:ps_maintain_263_methodinvocationexception\n" }),
    { code: "maintenance_ps_maintain_263_methodinvocationexception", recovery: "unknown" });
  assert.deepEqual(classifyUpdateFailure({ stderr: "arbitrary message", code: "ETIMEDOUT", killed: true }),
    { code: "maintenance_timeout", recovery: "unknown" });
  assert.deepEqual(classifyUpdateFailure({ stderr: "KTK_UPDATE_FAILURE:maintenance:secret/user" }),
    { code: "maintenance_failed", recovery: "unknown" });
  await assert.rejects(applyVerifiedRelease(offer, { updaterRoot: dir, dataRoot: dir,
    download: async () => bytes.length, invoke: async () => { throw rootCause; },
  }), error => error.code === "maintenance_tunnel_health_failed" && error.recovery === "locked" &&
    !JSON.stringify(error).includes("credentials"));
});

test("authenticated status persists failure reason and rollback state", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-updater-failed-status-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createUpdaterServer({ keyText: key, port: 0, updaterRoot: dir, dataRoot: dir,
    apply: async () => { throw Object.assign(new Error("not returned"),
      { code: "maintenance_mcp_selftest_failed", recovery: "healthy" }); },
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  assert.equal((await callLocalUpdater("update", offer, { keyText: key, port })).status, "accepted");
  let status;
  for (let attempt = 0; attempt < 30; attempt++) {
    status = await callLocalUpdater("status", null, { keyText: key, port });
    if (status.status === "failed") break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(status.status, "failed");
  assert.equal(status.code, "maintenance_mcp_selftest_failed");
  assert.equal(status.recovery, "healthy");
  assert.equal(JSON.parse(await readFile(path.join(dir, "status.json"), "utf8")).recovery, "healthy");
});

test("PowerShell privileged update uses SYSTEM gate and packaged maintenance, never arbitrary scripts", async () => {
  const script = await readFile(new URL("../../scripts/Run-KTKRemoteUpdate.ps1", import.meta.url), "utf8");
  const installer = await readFile(new URL("../../scripts/Install-KTKUpdater.ps1", import.meta.url), "utf8");
  const maintenance = await readFile(new URL("../../scripts/Maintain-KTKMCP.ps1", import.meta.url), "utf8");
  const unified = await readFile(new URL("../../scripts/Apply-KTKUnifiedRelease.ps1", import.meta.url), "utf8");
  const once = await readFile(new URL("../../scripts/Upgrade-KTKUpdaterOnce.ps1", import.meta.url), "utf8");
  const runnerSync = await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1", import.meta.url), "utf8");
  assert.match(script, /S-1-5-18/);
  assert.match(script, /ZipFile\]::OpenRead/);
  assert.match(script, /Apply-KTKUnifiedRelease\.ps1/);
  assert.match(script, /KTK_UPDATE_FAILURE/);
  assert.match(script, /KTK_UPDATE_CONTEXT/);
  assert.match(unified, /-Action Update -PackagePath \$PackagePath -Resume -UpdaterApproved/);
  assert.match(unified, /local-ai-opt-in\.json/);
  assert.match(unified, /if \(\$doLocalAI\) \{/);
  assert.match(unified, /KTK_MCP_UPDATE_ONLY/);
  assert.match(unified, /KTKQwenUserUpdater/);
  assert.match(unified, /Sync-KTKUserRunner\.ps1/);
  assert.match(unified, /\$updaterUpgradeOnly = \$Version -in @\('0\.18\.34','0\.18\.35','0\.18\.36','0\.18\.38','0\.18\.39','0\.18\.40','0\.18\.42','0\.18\.46','0\.18\.48'\)/);
  assert.match(unified, /\$diagnosticOnly = \$Version -ceq '0\.18\.37'/);
  assert.match(unified, /\$userRunnerOnly = \$Version -in @\('0\.18\.41','0\.18\.43','0\.18\.44','0\.18\.45','0\.18\.47','0\.18\.49','0\.18\.50','0\.18\.51','0\.18\.52','0\.18\.53','0\.18\.54','0\.18\.55','0\.18\.56','0\.18\.57','0\.18\.58','0\.18\.59','0\.18\.60','0\.18\.61','0\.18\.62','0\.18\.63','0\.18\.64','0\.18\.65','0\.18\.66','0\.18\.67','0\.18\.68','0\.18\.69','0\.18\.70','0\.18\.71','0\.18\.72','0\.18\.73','0\.18\.74','0\.18\.75','0\.18\.76','0\.18\.77','0\.18\.78','0\.18\.79'\)/);
  assert.match(unified, /if \(\$updaterUpgradeOnly -or \$diagnosticOnly -or \$userRunnerOnly\) \{ \$doLocalAI = \$false \}/);
  assert.match(unified, /if \(-not \(\$updaterUpgradeOnly -or \$diagnosticOnly\)\) \{ try \{/);
  assert.match(unified, /Upgrade-KTKUpdaterOnce\.ps1'\) -Version \$Version -Schedule/);
  assert.match(unified, /updater-upgrade-registration\.json/);
  assert.match(unified, /if \(\$Version -in @\('0\.18\.36','0\.18\.38','0\.18\.39','0\.18\.40','0\.18\.42','0\.18\.45','0\.18\.46','0\.18\.47','0\.18\.48','0\.18\.49','0\.18\.50','0\.18\.51','0\.18\.52','0\.18\.53','0\.18\.54','0\.18\.55','0\.18\.56','0\.18\.57','0\.18\.58','0\.18\.59','0\.18\.60','0\.18\.61','0\.18\.62','0\.18\.63','0\.18\.64','0\.18\.65','0\.18\.66','0\.18\.67','0\.18\.68','0\.18\.69','0\.18\.70','0\.18\.71','0\.18\.72','0\.18\.73','0\.18\.74','0\.18\.75','0\.18\.76','0\.18\.77','0\.18\.78','0\.18\.79'\)\) \{ Write-KTKUpgradeRegistration \$upgradeRegistration \}/);
  // Regression: KTK-only service rotation must create the public release and
  // registration receipt while model installation is deliberately disabled.
  assert.match(unified, /}\s*\$public = \$null\s*\$release = \$null[\s\S]*?if \(\$doLocalAI -or \$rotateUpdater\) \{\s*\$public = Join-Path/);
  assert.match(once, /updater_oneshot_requires_system/);
  assert.match(once, /Register-ScheduledTask/);
  assert.match(once, /Start-ScheduledTask/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce035/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce036/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce038/);
  assert.match(once, /KTKQwenUpdaterIntegrityOnce039/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce040/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce051/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce052/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce060/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce061/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce062/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce063/);
  assert.match(once, /KTKQwenUpdaterUpgradeOnce064/);
  assert.match(once, /\$Version -ceq '0\.18\.39'[\s\S]*?\$outcome = 'diagnosed'/);
  assert.match(once, /if \(\$Version -ceq '0\.18\.39' -and \$integrityChecks\)/);
  assert.match(once, /\$trustedPrincipal = \$principalSystemSid/);
  assert.doesNotMatch(once, /\$trustedPrincipal = \$\(if/);
  assert.match(once, /\$singleAction -and \$exactExecutable -and \$exactArguments -and \$trustedPrincipal/);
  assert.match(once, /Unregister-ScheduledTask/);
  assert.match(once, /\$status\.status -ceq 'updated'/);
  assert.match(once, /& \$installer -Live/);
  assert.doesNotMatch(once, /KTKQwenUserUpdater|Run-KTKLocalAIJob|Invoke-Expression|Restart-Computer/);
  assert.match(runnerSync, /user_runner_requires_system/);
  assert.match(runnerSync, /owner\.json/);
  assert.match(runnerSync, /Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath/);
  assert.match(runnerSync, /\.ktk-.*\.tmp/);
  assert.match(runnerSync, /\[IO\.File\]::Replace\(\$item\.temp, \$item\.target, \$item\.backup\)/);
  assert.match(runnerSync, /local-ai-job\.json/);
  assert.match(runnerSync, /\$job\.action -notin @\('prepare','repair'\)/);
  assert.match(runnerSync, /\[long\]\$job\.expires_at -le \$now/);
  assert.doesNotMatch(runnerSync, /Invoke-Expression|Start-Process|Set-ScheduledTask|Register-ScheduledTask/);
  assert.match(unified, /ps_\{0\}_\{1\}_\{2\}/);
  // This payload executes under the older 0.18.12 updater: it must repair
  // PATH itself before invoking maintenance, not rely on the new Node updater.
  assert.match(unified, /\$env:Path = \(Join-Path \$windowsRoot 'System32'\) \+ ';' \+ \$windowsRoot/);
  assert.ok(unified.indexOf("$env:Path =") < unified.indexOf("& (Join-Path $PackagePath 'Maintain-KTKMCP.ps1')"));
  assert.doesNotMatch(unified, /\[IO\.File\]::Replace\(\$next,\s*\$active,\s*\$null\)/);
  assert.match(unified, /\[IO\.File\]::Replace\(\$next,\s*\$active,\s*\$backup\)/);
  assert.match(maintenance, /updater_approval_requires_localsystem_live_update/);
  assert.match(maintenance, /KTK_RECOVERY_OK/);
  assert.match(maintenance, /try \{\s*# Stopping services is part of the transaction:[\s\S]*?Set-ManualStopped/);
  assert.match(installer, /KTKQwenUpdater\.exe/);
  assert.match(installer, /updater_existing_service_not_owned/);
  assert.match(installer, /KTK updater upgraded and healthy/);
  assert.match(installer, /Assert-UpdaterReady/);
  assert.doesNotMatch(installer, /(?<![A-Za-z])Invoke-Expression|\biex\b|Set-ExecutionPolicy/i);
});

test("0.18.41 updates only the approved interactive repair runner, without new model consent", async () => {
  const unified = await readFile(new URL("../../scripts/Apply-KTKUnifiedRelease.ps1", import.meta.url), "utf8");
  const runner = await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1", import.meta.url), "utf8");
  assert.match(unified, /\$userRunnerOnly = \$Version -in @\('0\.18\.41','0\.18\.43','0\.18\.44','0\.18\.45','0\.18\.47','0\.18\.49','0\.18\.50','0\.18\.51','0\.18\.52','0\.18\.53','0\.18\.54','0\.18\.55','0\.18\.56','0\.18\.57','0\.18\.58','0\.18\.59','0\.18\.60','0\.18\.61','0\.18\.62','0\.18\.63','0\.18\.64','0\.18\.65','0\.18\.66','0\.18\.67','0\.18\.68','0\.18\.69','0\.18\.70','0\.18\.71','0\.18\.72','0\.18\.73','0\.18\.74','0\.18\.75','0\.18\.76','0\.18\.77','0\.18\.78','0\.18\.79'\)/);
  assert.ok(unified.indexOf("$userRunnerOnly =") < unified.indexOf("if ($updaterUpgradeOnly -or $diagnosticOnly -or $userRunnerOnly) { $doLocalAI = $false }"));
  assert.match(unified, /if \(-not \(\$updaterUpgradeOnly -or \$diagnosticOnly\)\) \{ try \{\s*\$runnerOutput = @\(& \(Join-Path \$PackagePath 'Sync-KTKUserRunner.ps1'\)/);
  assert.match(unified, /if \(\$doLocalAI\) \{\s*# Verified user payload is retained/);
  assert.match(runner, /\$job\.action -notin @\('prepare','repair'\)/);
  assert.match(runner, /\$job\.schema -ne 1/);
  assert.match(runner, /\$job\.expires_at -le \$now/);
  assert.match(runner, /\$task\.Principal\.LogonType -ne 'Interactive'/);
  assert.match(runner, /\$task\.Principal\.RunLevel -ne 'Limited'/);
  assert.match(runner, /\[IO\.File\]::Replace\(\$item\.temp, \$item\.target, \$item\.backup\)/);
  assert.match(runner, /KTK_LOCAL_AI_APPROVED_JOB_REQUEUED/);
});

test("0.18.42 rotates the resident report reader through the service-only update", async () => {
  const unified = await readFile(new URL("../../scripts/Apply-KTKUnifiedRelease.ps1", import.meta.url), "utf8");
  const once = await readFile(new URL("../../scripts/Upgrade-KTKUpdaterOnce.ps1", import.meta.url), "utf8");
  assert.match(unified, /\$updaterUpgradeOnly = \$Version -in @\([^\r\n]*'0\.18\.42'/);
  assert.match(unified, /if \(\$updaterUpgradeOnly -or \$diagnosticOnly -or \$userRunnerOnly\) \{ \$doLocalAI = \$false \}/);
  assert.match(unified, /if \(-not \(\$updaterUpgradeOnly -or \$diagnosticOnly\)\) \{ try \{\s*\$runnerOutput/);
  assert.match(once, /'0\.18\.42'\) \{ 'KTKQwenUpdaterUpgradeOnce042' \}/);
});

test("0.18.43/44 refresh the original user's fixed runner without requeueing", async () => {
  const unified = await readFile(new URL("../../scripts/Apply-KTKUnifiedRelease.ps1", import.meta.url), "utf8");
  const runner = await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1", import.meta.url), "utf8");
  assert.match(unified, /\$userRunnerOnly = \$Version -in @\('0\.18\.41','0\.18\.43','0\.18\.44','0\.18\.45','0\.18\.47','0\.18\.49','0\.18\.50','0\.18\.51','0\.18\.52','0\.18\.53','0\.18\.54','0\.18\.55','0\.18\.56','0\.18\.57','0\.18\.58','0\.18\.59','0\.18\.60','0\.18\.61','0\.18\.62','0\.18\.63','0\.18\.64','0\.18\.65','0\.18\.66','0\.18\.67','0\.18\.68','0\.18\.69','0\.18\.70','0\.18\.71','0\.18\.72','0\.18\.73','0\.18\.74','0\.18\.75','0\.18\.76','0\.18\.77','0\.18\.78','0\.18\.79'\)/);
  assert.match(unified, /\$userRunnerOnly\) \{ \$doLocalAI = \$false \}/);
  assert.match(runner, /\$syncOnly = \$Version -in @\('0\.18\.43','0\.18\.44','0\.18\.45','0\.18\.47','0\.18\.49','0\.18\.50','0\.18\.51','0\.18\.52','0\.18\.53','0\.18\.54','0\.18\.55','0\.18\.56','0\.18\.57','0\.18\.58','0\.18\.59','0\.18\.60','0\.18\.61','0\.18\.62','0\.18\.63','0\.18\.64','0\.18\.65','0\.18\.66','0\.18\.67','0\.18\.68','0\.18\.69','0\.18\.70','0\.18\.71','0\.18\.72','0\.18\.73','0\.18\.74','0\.18\.75','0\.18\.76','0\.18\.77','0\.18\.78','0\.18\.79'\)/);
  assert.match(runner, /\$syncOnly -and \$task.State -ne 'Ready'/);
  assert.match(runner, /if \(\$syncOnly\) \{ return \}[^]*?schtasks\.exe/);
  for (const file of ["strata-installer.mjs", "sc117-model.mjs", "sc117-inference.mjs"]) {
    assert.ok(runner.includes("runtime\\" + file));
  }
});

test("explicit acceptance routes require HMAC and block update races while GPU task is running", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-acceptance-http-"));
  const keyText = randomBytes(32).toString("base64url");
  let calls = 0, running = false;
  const server = createUpdaterServer({ keyText, dataRoot: dir, port: 0,
    pcAcceptance: { isBusy: () => false, status: async () => ({ task_state: running ? "Running" : "Ready" }),
      diagnose: async () => { calls++; return { status: "queued", starts_model: false }; },
      preview: async () => { calls++; return { status: "planned_no_model_start" }; },
      run: async () => { calls++; running = true; return { status: "queued" }; } },
    apply: async () => { throw Error("must not update during acceptance"); } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(base + "/v1/cuda-acceptance/run", { method: "POST", body: "{}" })).status, 403);
  assert.equal(calls, 0);
  assert.equal((await fetch(base + "/v1/cuda-acceptance/diagnose", { method: "POST" })).status, 403);
  assert.equal((await callLocalUpdater("runtime_diagnostics", {}, { port, keyText })).starts_model, false);
  const invalidBody = '{"start":true}', diagnosticRoute = "/v1/cuda-acceptance/diagnose";
  assert.equal((await fetch(base + diagnosticRoute, { method: "POST", body: invalidBody,
    headers: signUpdateRequest(keyText, "POST", diagnosticRoute, invalidBody) })).status, 400);
  assert.equal((await callLocalUpdater("acceptance_preview", {}, { port, keyText })).status, "planned_no_model_start");
  const id = "a".repeat(32);
  await assert.rejects(callLocalUpdater("acceptance_run", { plan_id: id, confirmation: "yes" }, { port, keyText }), /confirmation_required/);
  assert.equal((await callLocalUpdater("acceptance_run", { plan_id: id, confirmation: `CONFIRM KTK CUDA ACCEPTANCE ${id}` }, { port, keyText })).status, "queued");
  assert.equal((await callLocalUpdater("acceptance_status", {}, { port, keyText })).task_state, "Running");
  const route = "/v1/update", body = "{}";
  assert.equal((await fetch(base + route, { method: "POST", body, headers: signUpdateRequest(keyText, "POST", route, body) })).status, 409);
  assert.equal(calls, 3);
});

test("fixed mobile routes are authenticated, validate args and block update while pending", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-mobile-http-"));
  const keyText = randomBytes(32).toString("base64url");
  let calls = 0, pending = false;
  const server = createUpdaterServer({ keyText, dataRoot: dir, port: 0,
    pcMobile: { isBusy: () => false, status: async () => ({ pending }),
      preview: async ({ operation }) => { calls++; return { status: "planned", operation }; },
      run: async () => { calls++; pending = true; return { status: "queued", completion_verified: false }; } },
    apply: async () => { throw Error("must not update during mobile setup"); } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port, base = "http://127.0.0.1:" + port;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  assert.equal((await fetch(base + "/v1/mobile-setup/run", { method: "POST", body: "{}" })).status, 403);
  assert.equal(calls, 0);
  await assert.rejects(callLocalUpdater("mobile_setup_preview", { operation: "provision_key", command: "whoami" }, { port, keyText }), /invalid_operation/);
  assert.equal((await callLocalUpdater("mobile_setup_preview", { operation: "provision_key" }, { port, keyText })).operation, "provision_key");
  const id = "a".repeat(32);
  await assert.rejects(callLocalUpdater("mobile_setup_run", { plan_id: id, confirmation: "yes" }, { port, keyText }), /confirmation_required/);
  assert.equal((await callLocalUpdater("mobile_setup_run", { plan_id: id, confirmation: "CONFIRM KTK MOBILE SETUP " + id }, { port, keyText })).completion_verified, false);
  assert.equal((await callLocalUpdater("mobile_job_status", {}, { port, keyText })).pending, true);
  const route = "/v1/update", body = "{}";
  assert.equal((await fetch(base + route, { method: "POST", body, headers: signUpdateRequest(keyText, "POST", route, body) })).status, 409);
  assert.equal(calls, 2);
});

test("0.18.66 registers only the verified fixed mobile runner and never requeues model work", async () => {
  const unified = await readFile(new URL("../../scripts/Apply-KTKUnifiedRelease.ps1", import.meta.url), "utf8");
  const runner = await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1", import.meta.url), "utf8");
  const installer = await readFile(new URL("../../scripts/Install-KTKUserUpdater.ps1", import.meta.url), "utf8");
  assert.match(unified, /\$userRunnerOnly = [^\r\n]*'0\.18\.66'/);
  assert.match(unified, /\$acceptanceRelease = [^\r\n]*'0\.18\.66'/);
  assert.match(runner, /\$syncOnly = [^\r\n]*'0\.18\.66'/);
  assert.match(runner, /\$mobileRelease = \$Version -in @\('0\.18\.66','0\.18\.67','0\.18\.68','0\.18\.69','0\.18\.70','0\.18\.71','0\.18\.72','0\.18\.73','0\.18\.74','0\.18\.75','0\.18\.76','0\.18\.77','0\.18\.78','0\.18\.79'\)/);
  assert.match(runner, /Run-KTKMobileSetup\.mjs/);
  assert.match(runner, /runtime\\mobile-setup-remote\.mjs/);
  assert.match(runner, /runtime\\mobile-setup-native\.mjs/);
  assert.match(runner, /Register-KTKMobileSetup\.ps1'\) -UserRoot \$root -OwnerSid \$sid/);
  assert.match(runner, /user_runner_mobile_task_busy/);
  assert.match(runner, /user_runner_mobile_panel_running/);
  assert.match(runner, /if \(\$syncOnly\) \{ return \}[^]*?schtasks\.exe/);
  assert.match(installer, /Run-KTKMobileSetup\.mjs/);
  assert.match(installer, /Register-KTKMobileSetup\.ps1'\) -UserRoot \$root -OwnerSid \$sid/);
});

test("mobile migration grants only enrolled user non-inherited ancestor metadata rights",async()=>{
  const runner=await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1",import.meta.url),"utf8");
  const block=runner.slice(runner.indexOf("function Grant-KTKMobileAncestorMetadata"),runner.indexOf("$mobileRelease ="));
  assert.match(block,/S-1-5-18/);
  assert.match(block,/FileSystemRights\]::ReadPermissions -bor\s*\[Security.AccessControl.FileSystemRights\]::ReadAttributes -bor \[Security.AccessControl.FileSystemRights\]::Traverse/);
  assert.match(block,/InheritanceFlags\]::None,\[Security.AccessControl.PropagationFlags\]::None/);
  assert.match(block,/foreach \(\$directory in @\(\$ktk,\$updater\)\)/);
  assert.match(block,/existing_write_untrusted/);
  assert.match(block,/concurrent_change/);
  assert.match(block,/Restore-KTKMobileAncestorMetadata/);
  assert.doesNotMatch(block,/FileSystemRights\]::FullControl|FileSystemRights\]::Modify|FileSystemRights\]::ReadAndExecute|icacls|RemoveAccessRule/);
  assert.match(runner,/\$mobileAclChanges = @\(Grant-KTKMobileAncestorMetadata \$sid\)/);
});

test("0.18.67 preserves fixed migration failure categories and rejects unsafe rollback",async()=>{
  const runner=await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1",import.meta.url),"utf8");
  const unified=await readFile(new URL("../../scripts/Apply-KTKUnifiedRelease.ps1",import.meta.url),"utf8");
  for(const stage of ["stage_files","replace_files","cuda_registration","ancestor_metadata","mobile_registration"])
    assert.ok(runner.includes("$failureStage = '"+stage+"'"));
  assert.match(runner, /throw \$failureCode/);
  assert.match(runner, /\^user_runner_\[a-z_\]\{3,55\}\$/);
  assert.match(runner, /\^mobile_setup_\[a-z_\]\{3,42\}\$/);
  assert.match(runner, /\^acceptance_\[a-z_\]\{3,42\}\$/);
  assert.match(runner, /-not \(Test-Path -LiteralPath \$item.backup -PathType Leaf\)/);
  assert.match(runner, /throw 'user_runner_rollback_required'/);
  assert.match(unified, /\^user_runner_\[a-z_\]\{3,55\}\$/);
});

test("0.18.68 reports fixed ACL conflict classes without changing the ancestor validation",async()=>{
  const unified=await readFile(new URL("../../scripts/Apply-KTKUnifiedRelease.ps1",import.meta.url),"utf8");
  const runner=await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1",import.meta.url),"utf8");
  const block=unified.slice(unified.indexOf("function Get-KTKMobileAclDiagnostic"),unified.indexOf("# One bounded, non-secret status"));
  assert.match(block,/Get-Acl -LiteralPath \$dir.path/);
  assert.match(block,/write_mask=\$mask/);
  assert.match(block,/conflicts.Count -ge 4/);
  assert.match(block,/inheritance=\[int\]\$ace.InheritanceFlags;propagation=\[int\]\$ace.PropagationFlags/);
  assert.doesNotMatch(block,/Set-Acl|icacls|Remove-Item|WriteAllText/);
  assert.match(unified,/\$report.mobile_acl = @\(Get-KTKMobileAclDiagnostic\)/);
  assert.match(runner,/throw 'user_runner_mobile_acl_existing_write_untrusted'/);
});

test("0.18.69 repairs only the observed parent Users write mask with protected-child guard and persistent backup",async()=>{
  const s=await readFile(new URL("../../scripts/Sync-KTKUserRunner.ps1",import.meta.url),"utf8");
  assert.match(s,/\$mask -ne 278/);
  assert.match(s,/\[int\]\$ace.AceFlags -ne 18/);
  assert.match(s,/\$ace.AccessMask = \$ace.AccessMask -band \(-bnot 278\)/);
  assert.match(s,/\$count -ne 1/);
  assert.match(s,/if \(-not \$childAcl.AreAccessRulesProtected\)/);
  assert.match(s,/Save-KTKMobileParentAclBackup \$item.before \$item.after/);
  assert.match(s,/FileMode\]::CreateNew/);
  assert.match(s,/if \(\$item.repair\) \{ Assert-KTKMobileChildAclSnapshot \$item.children \}/);
  assert.match(s,/user_runner_mobile_acl_rollback_required/);
});


test("mobile setup run returns only bounded structured refusals from authenticated updater", async () => {
  const keyText = randomBytes(32).toString("base64url");
  const plan_id = "a".repeat(32);
  const args = { plan_id, confirmation: "CONFIRM KTK MOBILE SETUP " + plan_id };
  for (const code of ["mobile_setup_plan_expired_or_mismatch", "mobile_setup_task_start_failed", "mobile_setup_published_job_unverified", "updater_busy"]) {
    const result = await callLocalUpdater("mobile_setup_run", args, { keyText, fetcher: async () => new Response(JSON.stringify({error:code}), {status:409}) });
    assert.deepEqual(result, {status:"refused", code, completion_verified:false, starts_model:false, key_sync:"not_checked", listener_identity:"not_checked"});
  }
  for (const [status, payload] of [[403,{error:"mobile_setup_busy"}], [409,{error:"private_error"}], [409,{error:"mobile_setup_busy", detail:"private"}]]) {
    await assert.rejects(callLocalUpdater("mobile_setup_run", args, { keyText, fetcher: async () => new Response(JSON.stringify(payload), {status}) }), /updater_unavailable/);
  }
  await assert.rejects(callLocalUpdater("mobile_setup_run", args, { keyText, fetcher: async () => new Response("not json", {status:409}) }), /updater_unavailable/);
});

test("0.18.79 updates the MCP service within the mobile handoff transaction", async () => {
  const read = name => readFile(new URL("../../scripts/" + name, import.meta.url), "utf8");
  const [apply, sync, handoff] = await Promise.all([
    read("Apply-KTKUnifiedRelease.ps1"), read("Sync-KTKUserRunner.ps1"), read("Move-KTKMobileListener.ps1"),
  ]);
  assert.match(apply, /\$preflightMobileHandoff = \$Version -ceq '0\.18\.79'/);
  assert.match(apply, /-Version \$Version -UpdateMcpAfterMobileHandoff/);
  assert.match(sync, /if \(\$UpdateMcpAfterMobileHandoff -and \(\$Version -cne '0\.18\.79' -or \$CheckOnly\)\)/);
  assert.match(sync, /Suspend-KTKMobileListener \$mobileHandoff[\s\S]+Complete-KTKMobileHandoff \$mobileHandoff[\s\S]+Maintain-KTKMCP\.ps1[\s\S]+\$syncSucceeded = \$true/);
  assert.match(sync, /-not \$syncSucceeded -and \$mobileHandoff -and \$mobileHandoff\.Touched[\s\S]+Restore-KTKMobileHandoff \$mobileHandoff/);
  assert.match(handoff, /\$name = 'KTKQwenMobilePanel'/);
  assert.match(handoff, /ExclusiveAddressUse = \$true/);
  assert.match(handoff, /RegisterTaskDefinition\(\$Handoff\.Name,\$definition,52,\$Handoff\.Sid,\$null,3,\$null\)/);
  assert.doesNotMatch(handoff, /\b(?:Stop-Process|Start-Process|Invoke-Expression|Unregister-ScheduledTask|Remove-Item)\b/);
});
