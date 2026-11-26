import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inspectKtkMobileSetupTask, queueKtkMobileSetupJob, mobileSetupInspectionScript } from "./mobile-setup-native.mjs";

const now=1800000000000;
const job={ schema:1, action:"provision_key", attempt:"a".repeat(32), created_at:now, expires_at:now+120000 };
const ready={ task_trusted:true, task_state:"Ready", job:null, report:null };
const encoded = obj => Buffer.from(JSON.stringify(obj)).toString("base64");
test("fixed native inspector parses bounded canonical JSON and fails closed", async () => {
  const response=await inspectKtkMobileSetupTask({ platform:"win32", invokeCommand:async (_exe,args,options)=>{
    assert.equal(options.shell,false);
    assert.equal(Buffer.from(args.at(-1),"base64").toString("utf16le"),mobileSetupInspectionScript);
    assert.match(mobileSetupInspectionScript,/KTKQwenUserUpdater/);
    assert.match(mobileSetupInspectionScript,/KTKQwenMobileSetup/);
    assert.match(mobileSetupInspectionScript,/Assert-Protected/);
    assert.doesNotMatch(mobileSetupInspectionScript,/Start-ScheduledTask|Register-ScheduledTask|Set-Acl|Invoke-RestMethod/);
    return {stdout:encoded({...ready,owner_path:"PRIVATE"})};
  }});
  assert.deepEqual(response,ready);
  for(const stdout of ["PRIVATE",encoded({task_trusted:false}),"A".repeat(20000)])
    assert.equal(await inspectKtkMobileSetupTask({platform:"win32",invokeCommand:async()=>({stdout})}),null);
  assert.equal(await inspectKtkMobileSetupTask({platform:"linux",invokeCommand:async()=>{throw Error("unexpected");}}),null);
});
test("native Windows PowerShell parses the inspection script without executing it",async()=>{
  if(process.platform!=="win32")return;
  const script="$e=$null;$t=$null;$null=[System.Management.Automation.Language.Parser]::ParseInput([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+Buffer.from(mobileSetupInspectionScript).toString("base64")+"')),[ref]$t,[ref]$e);if($e.Count -ne 0){throw 'parse_failed'}";
  await promisify(execFile)(path.win32.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),
    ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(script,"utf16le").toString("base64")],{windowsHide:true,timeout:15000});
});
async function fixture(t) {
  const dataRoot=await mkdtemp(path.join(os.tmpdir(),"ktk-mobile-queue-"));
  t.after(()=>rm(dataRoot,{recursive:true,force:true}));
  await mkdir(path.join(dataRoot,"public"));
  const file=path.join(dataRoot,"public","mobile-setup-job.json");
  const inspect=async()=>{
    try{return {...ready,job:JSON.parse(await readFile(file,"utf8"))};}
    catch(e){if(e.code==="ENOENT")return ready;throw e;}
  };
  const calls=[];
  return {file,calls,options:{dataRoot,platform:"win32",now:()=>now,inspect,
    invokeCommand:async(exe,args,options)=>{calls.push({exe,args,options});return {stdout:"ok"};}}};
}
test("queue writes only the fixed request and starts only the fixed task",async t=>{
  const f=await fixture(t);
  assert.deepEqual(await queueKtkMobileSetupJob(job,f.options),{status:"queued"});
  assert.deepEqual(JSON.parse(await readFile(f.file,"utf8")),job);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0].args,["/run","/tn","KTKQwenMobileSetup"]);
  assert.equal(f.calls[0].options.shell,false);
  await assert.rejects(queueKtkMobileSetupJob({...job,attempt:"b".repeat(32)},f.options),/untrusted_or_busy/);
  assert.equal(f.calls.length,1);
});
test("untrusted task or invalid job never writes or starts",async t=>{
  const f=await fixture(t);
  await assert.rejects(queueKtkMobileSetupJob(job,{...f.options,inspect:async()=>null}),/untrusted_or_busy/);
  await assert.rejects(queueKtkMobileSetupJob({...job,command:"whoami"},f.options),/invalid_or_expired/);
  await assert.rejects(lstat(f.file),{code:"ENOENT"});
  assert.equal(f.calls.length,0);
});
test("task changed after publication or a failed scheduler call is not success",async t=>{
  const f=await fixture(t);
  let count=0;
  await assert.rejects(queueKtkMobileSetupJob(job,{...f.options,inspect:async()=>++count===1?ready:null}),/published_job_unverified/);
  assert.equal(f.calls.length,0);
  assert.deepEqual(JSON.parse(await readFile(f.file,"utf8")),job);
  const next=await fixture(t);
  await assert.rejects(queueKtkMobileSetupJob(job,{...next.options,invokeCommand:async()=>{throw Error("PRIVATE");}}),/task_start_failed/);
  assert.deepEqual(JSON.parse(await readFile(next.file,"utf8")),job);
});
test("existing non-regular job is refused even if inspection was stale",async t=>{
  const f=await fixture(t);
  await mkdir(f.file);
  await assert.rejects(queueKtkMobileSetupJob(job,{...f.options,inspect:async()=>ready}),/job_untrusted/);
  assert.equal(f.calls.length,0);
});

 test("native mobile inspection projects only bounded scheduler execution metadata", async()=>{
  const raw={...ready,task_last_result:28,task_last_run_utc:new Date(now).toISOString(),private:"SECRET"};
  const inspect=async value=>inspectKtkMobileSetupTask({platform:"win32",invokeCommand:async()=>({stdout:encoded(value)})});
  assert.deepEqual(await inspect(raw),{...ready,task_last_result:28,task_last_run_utc:raw.task_last_run_utc});
  for(const bad of [{...raw,task_last_result:-1},{...raw,task_last_result:4294967296},{...raw,task_last_run_utc:"PRIVATE"}])assert.deepEqual(await inspect(bad),ready);
});
