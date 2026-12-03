import test from "node:test";
import assert from "node:assert/strict";
import { classifyMobileSetupExit, readProtectedMobileSetupJob, runFixedMobileSetupAction, runMobileSetupJob, validateMobileSetupJob } from "./Run-KTKMobileSetup.mjs";
const now = 1800000000000;
const job = { schema: 1, action: "provision_key", attempt: "1".repeat(32), created_at: now - 1000, expires_at: now + 119000 };
function fixture(overrides = {}) {
  const calls = [], reports = [];
  return { calls, reports, options: {
    platform: "win32", arch: "x64", localAppData: "C:\\Users\\Owner\\AppData\\Local", now: () => now,
    verifyUser: async () => calls.push("owner"), readJob: async () => job,
    inspect: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    acquireLock: async () => { calls.push("lock"); return async () => calls.push("unlock"); },
    consume: async () => calls.push("consume"), report: async value => reports.push(value),
    run: async action => { calls.push(action); return "KTK_MOBILE_KEY_VERIFIED"; },
    ...overrides,
  } };
}
test("mobile setup accepts only fixed fresh one-shot requests", () => {
  for (const action of ["inspect_key", "provision_key", "start_listener"]) assert.equal(validateMobileSetupJob({ ...job, action }, now).action, action);
  for (const changed of [{ ...job, command: "whoami" }, { ...job, token: "secret" }, { ...job, action: "sync_key" },
    { ...job, expires_at: now }, { ...job, created_at: now + 1 }, { ...job, expires_at: now + 300000 },
    { ...job, attempt: ["1".repeat(32)] }]) assert.throws(() => validateMobileSetupJob(changed, now), /invalid_or_expired/);
});
test("original-user key job consumes before mutation and emits no key", async () => {
  const f = fixture();
  const result = await runMobileSetupJob(f.options);
  assert.deepEqual(f.calls, ["owner", "lock", "consume", "provision_key", "unlock"]);
  assert.equal(result.key_state, "verified");
  assert.equal(result.model_started, false);
  assert.equal(result.key_sync, "not_checked");
  assert.equal(result.listener_state, "not_checked");
  assert.deepEqual(f.reports, [result]);
  assert.equal(Object.hasOwn(result, "key"), false);
});
test("untrusted user, stale request, service profile, replay and directory junction stop before action", async () => {
  for (const override of [
    { verifyUser: async () => { throw Error("owner_denied"); } },
    { readJob: async () => ({ ...job, expires_at: now }) },
    { localAppData: "C:\\Windows\\ServiceProfiles\\LocalService\\AppData\\Local" },
    { consume: async () => { throw Error("already_consumed"); } },
    { inspect: async () => ({ isDirectory: () => true, isSymbolicLink: () => true }) },
  ]) {
    const f = fixture(override);
    await assert.rejects(runMobileSetupJob(f.options));
    assert.ok(!f.calls.includes("provision_key"));
    assert.deepEqual(f.reports, []);
  }
});
test("status is not confused with actual listener or key synchronization", async () => {
  const f = fixture({ readJob: async () => ({ ...job, action: "start_listener" }),
    run: async () => "KTK_MOBILE_LISTENER_START_REQUESTED" });
  const result = await runMobileSetupJob(f.options);
  assert.equal(result.listener_state, "start_requested");
  assert.equal(result.key_sync, "not_checked");
  assert.equal(result.inference_tested, false);
  const bad = fixture({ run: async () => "some secret" });
  await assert.rejects(runMobileSetupJob(bad.options), /response_invalid/);
  assert.deepEqual(bad.reports, []);
});
test("fixed PowerShell only checks or provisions a key or requests a limited listener start", async () => {
  for (const [action, marker] of [["inspect_key", "KTK_MOBILE_KEY_ABSENT"], ["provision_key", "KTK_MOBILE_KEY_VERIFIED"],
    ["start_listener", "KTK_MOBILE_LISTENER_START_REQUESTED"]]) {
    assert.equal(await runFixedMobileSetupAction(action, { invokeCommand: async (_exe, args, options) => {
      assert.deepEqual(args.slice(2, 4), ["-ExecutionPolicy", "RemoteSigned"]);
      assert.equal(options.shell, false);
      const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
      assert.match(script, /Verify-KTKPackage\.ps1/);
      assert.match(script, /release-0\.18\.76/);
      assert.match(script, /Assert-MobilePackageTree/);
      assert.match(script, /untrusted_package_acl/);
      assert.doesNotMatch(script, /Set-Acl|icacls|ProgramFiles/);
      assert.match(script, /Provision-KTKMobileKey\.ps1'\) -CheckOnly/);
      assert.doesNotMatch(script, /Invoke-RestMethod|Sync-KTKMobileKey|Start-KTKLocalChat|\/api\/load/);
      assert.equal(script.includes(" -Create"), action === "provision_key");
      assert.equal(script.includes(" -Register -Start"), action === "start_listener");
      return { stdout: marker + "\n" };
    } }), marker);
  }
  await assert.rejects(runFixedMobileSetupAction("powershell"), /action_denied/);
});
test("protected request reader verifies ACL and returns only validated JSON", async () => {
  const result = await readProtectedMobileSetupJob({ invokeCommand: async (_exe, args) => {
    const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
    assert.match(script, /mobile-setup-job\.json/);
    assert.match(script, /Get-Acl/);
    assert.match(script, /untrusted_job_acl/);
    assert.match(script, /ReparsePoint/);
    return { stdout: Buffer.from(JSON.stringify(job)).toString("base64") };
  } });
  assert.deepEqual(result, job);
  await assert.rejects(readProtectedMobileSetupJob({ invokeCommand: async () => ({ stdout: "not JSON" }) }), /job_untrusted/);
});

test("pairing runner exposes only public parameters and accepts bounded ciphertext", async () => {
  const pub={pairing_id:"a".repeat(48),n:"A".repeat(512),e:"AQAB"};
  const pairing={pairing_id:pub.pairing_id,ciphertext:"B".repeat(512)};
  assert.deepEqual(await runFixedMobileSetupAction("pairing_prepare",{invokeCommand:async(_exe,args,opts)=>{
    assert.match(Buffer.from(args.at(-1),"base64").toString("utf16le"),/-PreparePairing/);
    assert.equal(opts.env.KTK_MOBILE_PAIRING_ENVELOPE,"");
    return {stdout:JSON.stringify(pub)};
  }}),pub);
  assert.equal(await runFixedMobileSetupAction("pairing_import",{pairing,invokeCommand:async(_exe,args,opts)=>{
    assert.match(Buffer.from(args.at(-1),"base64").toString("utf16le"),/-ImportPairing/);
    assert.deepEqual(JSON.parse(opts.env.KTK_MOBILE_PAIRING_ENVELOPE),pairing);
    return {stdout:"KTK_MOBILE_PAIRING_IMPORTED"};
  }}),"KTK_MOBILE_PAIRING_IMPORTED");
  await assert.rejects(runFixedMobileSetupAction("pairing_import",{pairing:{...pairing,secret:"PRIVATE"}}),/pairing_invalid/);
  const f=fixture({readJob:async()=>({...job,action:"pairing_prepare"}),run:async()=>pub});
  const receipt=await runMobileSetupJob(f.options);
  assert.equal(receipt.key_state,"absent");assert.deepEqual(receipt.pairing,pub);assert.equal(receipt.key_sync,"not_checked");
  const g=fixture({readJob:async()=>({...job,action:"pairing_import",pairing}),
    run:async(action,opts)=>{assert.equal(action,"pairing_import");assert.deepEqual(opts.pairing,pairing);return "KTK_MOBILE_PAIRING_IMPORTED";}});
  const result=await runMobileSetupJob(g.options);
  assert.equal(result.pairing_imported,true);assert.equal(result.key_state,"verified");assert.equal(result.key_sync,"not_checked");
  assert.equal(Object.hasOwn(result,"pairing"),false);
});

 test("mobile runner reports bounded failure stages through task exit codes", async () => {
  for (const [override, code] of [
    [{verifyUser:async()=>{throw Error("private");}},21],
    [{readJob:async()=>{throw Error("private");}},22],
    [{acquireLock:async()=>{throw Error("private");}},26],
    [{consume:async()=>{throw Error("private");}},27],
    [{run:async()=>{throw Object.assign(Error("private"),{code:"mobile_setup_fixed_script_failed"});}},28],
    [{run:async()=>"invalid"},29],
    [{report:async()=>{throw Error("private");}},30],
  ]) {const f=fixture(override);await assert.rejects(runMobileSetupJob(f.options), e=>classifyMobileSetupExit(e)===code);}
  assert.equal(classifyMobileSetupExit(Error("private")),1);
});


test("fixed PowerShell setup preserves only bounded stage exit codes", async () => {
  for (const code of [40,41,42,43,44,45,46,47,48,49]) {
    const invokeCommand=async()=>{throw Object.assign(Error("PRIVATE PATH OR KEY"),{code,stderr:"PRIVATE"});};
    await assert.rejects(runFixedMobileSetupAction("inspect_key",{invokeCommand}), e=>classifyMobileSetupExit(e)===code && !String(e).includes("PRIVATE"));
  }
  for (const code of [1,50,"40","ETIMEDOUT",null]) {
    const invokeCommand=async()=>{throw Object.assign(Error("PRIVATE"),{code});};
    await assert.rejects(runFixedMobileSetupAction("inspect_key",{invokeCommand}), e=>classifyMobileSetupExit(e)===28 && !String(e).includes("PRIVATE"));
  }
  await assert.rejects(readProtectedMobileSetupJob({invokeCommand:async()=>{throw Object.assign(Error("PRIVATE"),{code:40});}}),e=>classifyMobileSetupExit(e)===28);
});
test("fixed action marks each protected PowerShell boundary and catches without forwarding exception content", async()=>{
  const invokeCommand=async(_exe,args)=>{
    const script=Buffer.from(args.at(-1),"base64").toString("utf16le");
    for(const code of [40,41,42,43,44,45]) assert.match(script,new RegExp("\\$ktkMobileStage\\s*=\\s*"+code+"\\b"));
    assert.match(script,/catch\s*\{\s*exit\s+\$ktkMobileStage\s*\}/);
    assert.doesNotMatch(script,/Set-Acl|icacls|ExecutionPolicy|Write-Error/);
    return {stdout:"KTK_MOBILE_KEY_ABSENT"};
  };
  assert.equal(await runFixedMobileSetupAction("inspect_key",{invokeCommand}),"KTK_MOBILE_KEY_ABSENT");
});

test("listener startup distinguishes configuration and scheduler start failures", async () => {
  const invokeCommand = async (_exe, args) => {
    const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
    assert.match(script, /\$ktkMobileStage=48\s+.+Configure-KTKMobileStartup\.ps1.+-CheckOnly/);
    assert.match(script, /\$ktkMobileStage=49\s+.+Configure-KTKMobileStartup\.ps1.+-Register -Start/);
    return { stdout: "KTK_MOBILE_LISTENER_START_REQUESTED" };
  };
  assert.equal(await runFixedMobileSetupAction("start_listener", { invokeCommand }), "KTK_MOBILE_LISTENER_START_REQUESTED");
});
