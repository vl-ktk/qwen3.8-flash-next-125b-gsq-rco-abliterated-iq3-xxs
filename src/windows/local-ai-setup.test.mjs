import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertLocalAiHardware, assertLocalAiPreparationHardware, localAiCancelRequested, localAiSetupPlan, queryLocalAiPreflight, runLocalAiSetup } from "./local-ai-setup.mjs";

const GIB = 2 ** 30;
const inventory = async () => ({
  pc: { os: { architecture: "AMD64" }, ram: { total_bytes: 64 * GIB }, gpu: { status: "ok", gpus: [{ vram_total_bytes: 23 * GIB }] } },
  storage: { volumes: [{ drive: "D:", free_bytes: 140_000_000_000 }] },
});

async function fixture(t, overrides = {}) {
  const statusDir = await mkdtemp(path.join(os.tmpdir(), "ktk-setup-test-"));
  t.after(() => rm(statusDir, { recursive: true, force: true }));
  const calls = [];
  const defaults = {
    approved: true, platform: "win32", arch: "x64", statusDir, inventory,
    acquireLock: async () => { calls.push("lock"); return async () => { calls.push("unlock"); }; },
    installRuntime: async ({ onStage }) => { calls.push("strata"); await onStage("installing_cuda_engine"); return { status: "installed" }; },
    prepareModel: async ({ onStage, onProgress }) => {
      calls.push("model");
      await onStage("downloading", { file_index: 1, files_total: 6 });
      await onProgress({ bytes_done: 50, bytes_total: 100, file_index: 1, files_total: 6 });
      await onStage("packing");
      await onStage("prepared");
      return { status: "prepared_for_inference_test", root: "D:\\KTK\\Models\\SC117-IQ3_XXS" };
    },
    testInference: async ({ modelRoot, onStage }) => {
      assert.equal(modelRoot, "D:\\KTK\\Models\\SC117-IQ3_XXS");
      calls.push("inference");
      await onStage("verified");
      return { status: "inference_verified_and_stopped", inference_tested: true };
    },
    timeNow: () => 5000,
  };
  return { opts: { ...defaults, ...overrides }, calls, statusDir };
}

test("read-only combined plan shows all five stages and retry behavior", () => {
  const plan = localAiSetupPlan();
  assert.equal(plan.status, "planned_no_changes");
  assert.equal(plan.phases.length, 5);
  assert.equal(plan.interactive_user_required, true);
  assert.equal(plan.requires_explicit_installer_approval, true);
  assert.match(plan.result_report, /LocalAI\\result\.json$/);
  assert.match(plan.cancellation, /safe_checkpoint/);
});

test("per-run cancellation token ignores stale requests and accepts only current run", async t => {
  const f = await fixture(t);
  assert.equal(await localAiCancelRequested(f.statusDir, "a".repeat(32)), false);
  await writeFile(path.join(f.statusDir, "cancel-request.txt"), "a".repeat(32));
  assert.equal(await localAiCancelRequested(f.statusDir, "b".repeat(32)), false);
  assert.equal(await localAiCancelRequested(f.statusDir, "a".repeat(32)), true);
  await writeFile(path.join(f.statusDir, "cancel-request.txt"), "x".repeat(200));
  await assert.rejects(localAiCancelRequested(f.statusDir, "a".repeat(32)), /localai_cancel_request_untrusted/);
});

test("explicit cancellation stops before Strata/model and reports safely retained data", async t => {
  const f = await fixture(t, { cancelRequested: async () => true });
  await assert.rejects(runLocalAiSetup(f.opts), /localai_user_cancelled/);
  assert.deepEqual(f.calls, ["lock", "unlock"]);
  const result = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.equal(result.status, "cancelled");
  assert.equal(result.code, "localai_user_cancelled");
  assert.equal(result.retained, "verified_and_partial_artifacts");
});

test("pausing one attempt and resuming another retains the explicit one-time acceptance gate", async t => {
  let pause = true;
  const f = await fixture(t, { cancelRequested: async () => pause && f.calls.includes("model") });
  await assert.rejects(runLocalAiSetup(f.opts), /localai_user_cancelled/);
  assert.equal(f.calls.includes("inference"), false);
  pause = false;
  const result = await runLocalAiSetup(f.opts);
  assert.equal(result.runtime_state, "stopped");
  assert.equal(f.calls.filter(step => step === "inference").length, 1);
});

test("a previously interrupted owned Strata install is recovered before inference and retried once", async t => {
  let starts = 0;
  const f = await fixture(t, {
    installRuntime: async () => {
      f.calls.push("strata");
      if (++starts === 1) throw Object.assign(Error("incomplete"), { code: "strata_existing_install_unrecognized" });
      return { status: "installed" };
    },
    recoverRuntime: async ({ ownerApproved }) => {
      assert.equal(ownerApproved, true);
      f.calls.push("recover");
      return { status: "incomplete_install_removed" };
    },
  });
  assert.equal((await runLocalAiSetup(f.opts)).runtime_state, "stopped");
  assert.deepEqual(f.calls, ["lock", "strata", "recover", "strata", "model", "inference", "unlock"]);
});

test("unrecognized Strata tree is never erased or passed to inference", async t => {
  const f = await fixture(t, {
    installRuntime: async () => { f.calls.push("strata"); throw Object.assign(Error("unrecognized"), { code: "strata_existing_install_unrecognized" }); },
    recoverRuntime: async () => { f.calls.push("recover"); throw Object.assign(Error("untrusted"), { code: "strata_recovery_denied" }); },
  });
  await assert.rejects(runLocalAiSetup(f.opts), /strata_recovery_denied/);
  assert.deepEqual(f.calls, ["lock", "strata", "recover", "unlock"]);
});

test("cancel timer aborts stalled model download and never starts inference", async t => {
  const f = await fixture(t, {
    cancelRequested: async () => f.calls.includes("model"),
    prepareModel: async ({ signal }) => {
      f.calls.push("model");
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  });
  await assert.rejects(runLocalAiSetup(f.opts), /localai_user_cancelled/);
  assert.deepEqual(f.calls, ["lock", "strata", "model", "unlock"]);
  const result = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.equal(result.status, "cancelled");
  assert.equal(result.phase, "model");
});

test("preflight tolerates actual 3090 Ti VRAM reporting but refuses unknown device", async () => {
  const valid = await inventory();
  assert.deepEqual(assertLocalAiHardware(valid.pc, valid.storage), { ram_gib: 64, gpu: "nvidia_20gib_or_more", disks_detected: true });
  assert.throws(() => assertLocalAiHardware({ ...valid.pc, ram: { total_bytes: 31 * GIB } }, valid.storage), /ram_below/);
  assert.throws(() => assertLocalAiHardware({ ...valid.pc, gpu: { status: "unavailable", gpus: [] } }, valid.storage), /nvidia_20gib_unverified/);
  assert.throws(() => assertLocalAiHardware({ ...valid.pc, os: { architecture: "x86" } }, valid.storage), /windows_x64_unverified/);
  assert.throws(() => assertLocalAiHardware(valid.pc, { volumes: [{ drive: "Z:", free_bytes: 100 }] }), /fixed_disk_unverified/);
});

test("download-only preflight accepts exactly Windows-observed RTX 3090 Ti plus CUDA driver DLL, without claiming inference", async () => {
  const valid = await inventory();
  const unknownGpu = { ...valid.pc, gpu: { status: "unavailable", gpus: [] } };
  const displayAudit = { display_drivers: [{ name: "NVIDIA GeForce RTX 3090 Ti", driver_version: "32.0.16.1088" }] };
  const installAudit = { cuda_driver_dll_present: true };
  assert.deepEqual(assertLocalAiPreparationHardware(unknownGpu, valid.storage, displayAudit, installAudit), {
    ram_gib: 64, disks_detected: true, gpu: "nvidia_3090ti_display_metadata_only", vram_gib: null, cuda_execution: "not_tested",
  });
  assert.deepEqual(assertLocalAiPreparationHardware(valid.pc, valid.storage), {
    ram_gib: 64, disks_detected: true, gpu: "nvidia_20gib_observed", cuda_execution: "not_tested",
  });
  assert.throws(() => assertLocalAiHardware(unknownGpu, valid.storage), /nvidia_20gib_unverified/);
  assert.throws(() => assertLocalAiPreparationHardware(unknownGpu, valid.storage, displayAudit, { cuda_driver_dll_present: false }), /display_or_cuda_driver_unverified/);
  assert.throws(() => assertLocalAiPreparationHardware(unknownGpu, valid.storage, { display_drivers: [{ name: "NVIDIA GeForce RTX 3080", driver_version: "32.0.16.1088" }] }, installAudit), /display_or_cuda_driver_unverified/);
  assert.throws(() => assertLocalAiPreparationHardware(unknownGpu, valid.storage, { display_drivers: [{ name: "NVIDIA GeForce RTX 3090 Ti", driver_version: "unknown" }] }, installAudit), /display_or_cuda_driver_unverified/);
  assert.throws(() => assertLocalAiPreparationHardware({ ...valid.pc, gpu: { status: "ok", gpus: [{ vram_total_bytes: 8 * GIB }] } }, valid.storage, displayAudit, installAudit), /nvidia_20gib_unverified/);
  assert.throws(() => assertLocalAiPreparationHardware({ ...unknownGpu, ram: { total_bytes: 16 * GIB } }, valid.storage, displayAudit, installAudit), /ram_below_32gib/);
});

test("preparation only requests extra read-only Windows evidence when nvidia-smi is unavailable", async () => {
  const valid = await inventory();
  const calls = [];
  const outputs = {
    pc_preflight: { ...valid.pc, gpu: { status: "unavailable", gpus: [] } },
    storage_check: valid.storage,
    pc_gpu_audit: { display_drivers: [{ name: "NVIDIA GeForce RTX 3090 Ti", driver_version: "32.0.16.1088" }] },
    pc_install_diagnostics: { cuda_driver_dll_present: true },
  };
  const registry = { call: async (name, args) => { assert.deepEqual(args, {}); calls.push(name); return outputs[name]; } };
  const observed = await queryLocalAiPreflight({ registry });
  assert.equal(assertLocalAiPreparationHardware(observed.pc, observed.storage, observed.gpuAudit, observed.installAudit).gpu, "nvidia_3090ti_display_metadata_only");
  assert.deepEqual(calls.sort(), Object.keys(outputs).sort());
  calls.length = 0;
  outputs.pc_preflight = valid.pc;
  const verified = await queryLocalAiPreflight({ registry });
  assert.equal(verified.gpuAudit, undefined);
  assert.deepEqual(calls.sort(), ["pc_preflight", "storage_check"]);
});

test("GUI continues pinned download on corroborated 3090 Ti when nvidia-smi fails, but still requires inference", async t => {
  const valid = await inventory();
  const fallback = async () => ({
    pc: { ...valid.pc, gpu: { status: "unavailable", reason: "nvidia_smi_nonzero_exit", gpus: [] } },
    storage: valid.storage,
    gpuAudit: { display_drivers: [{ name: "NVIDIA GeForce RTX 3090 Ti", driver_version: "32.0.16.1088" }] },
    installAudit: { cuda_driver_dll_present: true },
  });
  const events = [];
  const f = await fixture(t, { inventory: fallback,
    reportFactory: async () => ({ status: value => events.push(value), result: async () => {} }),
    testInference: async () => { f.calls.push("inference"); throw Object.assign(Error("cuda_failure"), { code: "sc117_runtime_generation_not_ready" }); },
  });
  await assert.rejects(runLocalAiSetup(f.opts), /generation_not_ready/);
  assert.deepEqual(f.calls, ["lock", "strata", "model", "inference", "unlock"]);
  const preflight = events.find(event => event.phase === "preflight_complete");
  assert.equal(preflight.detail.gpu, "nvidia_3090ti_display_metadata_only");
  assert.equal(preflight.detail.vram_gib, null);
  assert.equal(preflight.detail.cuda_execution, "not_tested");
  assert.equal(events.some(event => event.phase === "complete"), false);
});

test("GUI rejects unknown GPU or missing CUDA driver before download even if display reports NVIDIA", async t => {
  const valid = await inventory();
  const base = { pc: { ...valid.pc, gpu: { status: "unavailable", gpus: [] } }, storage: valid.storage,
    gpuAudit: { display_drivers: [{ name: "NVIDIA GeForce RTX 3090 Ti", driver_version: "32.0.16.1088" }] } };
  const f = await fixture(t, { inventory: async () => ({ ...base, installAudit: { cuda_driver_dll_present: false } }) });
  await assert.rejects(runLocalAiSetup(f.opts), /display_or_cuda_driver_unverified/);
  assert.deepEqual(f.calls, ["lock", "unlock"]);
  const report = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.equal(report.status, "failed");
  assert.equal(report.phase, "preflight");
});

test("one action runs A>B>C>D and records success with no credentials", async t => {
  const f = await fixture(t);
  const result = await runLocalAiSetup(f.opts);
  assert.equal(result.status, "passed");
  assert.equal(result.inference_verified, true);
  assert.equal(result.runtime_state, "stopped");
  assert.deepEqual(f.calls, ["lock", "strata", "model", "inference", "unlock"]);
  const json = await readFile(path.join(f.statusDir, "status.json"), "utf8");
  const final = JSON.parse(json);
  assert.equal(final.phase, "complete");
  assert.equal(final.percent, 100);
  const report = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.equal(report.status, "passed");
  assert.equal(report.inference_verified, true);
  assert.equal(report.runtime_state, "stopped");
  // Preflight data must describe real resources, not invented GPU/SSD facts.
  const observed = [];
  const f2 = await fixture(t, { reportFactory: async () => ({ status: value => observed.push(value), result: async () => {} }) });
  await runLocalAiSetup(f2.opts);
  const preflight = observed.find(value => value.phase === "preflight_complete");
  assert.equal(preflight.detail.ram_gib, 64);
  assert.equal(preflight.detail.vram_gib, 23);
  assert.deepEqual(preflight.detail.drives, [{ drive: "D:", free_gib: 130 }]);
  assert.ok(preflight.detail.download_bytes > 76_000_000_000);
  assert.doesNotMatch(json + JSON.stringify(report), /api_key|authorization|password|secret/i);
});

test("no approval or wrong OS refuses before acquiring lock or writing", async t => {
  const f = await fixture(t);
  await assert.rejects(runLocalAiSetup({ ...f.opts, approved: false }), /approval_required/);
  await assert.rejects(runLocalAiSetup({ ...f.opts, platform: "linux" }), /windows_x64_required/);
  assert.deepEqual(f.calls, []);
});

test("preflight failure leaves no Strata/model files and writes retry report", async t => {
  const f = await fixture(t, { inventory: async () => ({ pc: { os: { architecture: "x86" } }, storage: { volumes: [] } }) });
  await assert.rejects(runLocalAiSetup(f.opts), /windows_x64_unverified/);
  assert.deepEqual(f.calls, ["lock", "unlock"]);
  const report = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.deepEqual({ status: report.status, phase: report.phase, code: report.code, retry: report.retry },
    { status: "failed", phase: "preflight", code: "localai_windows_x64_unverified", retry: "rerun_same_setup_exe" });
});

test("model failure preserves artifact retry semantics and does not launch inference", async t => {
  const f = await fixture(t, { prepareModel: async () => { f.calls.push("model"); throw Object.assign(Error("broken"), { code: "sc117_download_interrupted" }); } });
  await assert.rejects(runLocalAiSetup(f.opts), /sc117_download_interrupted/);
  assert.deepEqual(f.calls, ["lock", "strata", "model", "unlock"]);
  const report = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.equal(report.phase, "model");
  assert.equal(report.retained, "verified_artifacts");
});

test("inference failure refuses to declare ready and releases session lock", async t => {
  const f = await fixture(t, { testInference: async () => { f.calls.push("inference"); throw Object.assign(Error("not ready"), { code: "sc117_runtime_generation_not_ready" }); } });
  await assert.rejects(runLocalAiSetup(f.opts), /generation_not_ready/);
  assert.deepEqual(f.calls, ["lock", "strata", "model", "inference", "unlock"]);
  const report = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.equal(report.phase, "inference");
  assert.equal(report.status, "failed");
});

test("one-click retry accepts existing installed runtime and already-prepared model", async t => {
  const f = await fixture(t, {
    installRuntime: async () => { f.calls.push("strata"); return { status: "already_installed" }; },
    prepareModel: async () => { f.calls.push("model"); return { status: "already_prepared_not_rehashed", root: "D:\\KTK\\Models\\SC117-IQ3_XXS" }; },
  });
  assert.equal((await runLocalAiSetup(f.opts)).status, "passed");
  assert.deepEqual(f.calls, ["lock", "strata", "model", "inference", "unlock"]);
});

test("unknown response from a phase fails closed rather than reporting a false pass", async t => {
  const f = await fixture(t, { testInference: async () => ({ status: "error", inference_tested: false }) });
  await assert.rejects(runLocalAiSetup(f.opts), /inference_not_verified/);
  const report = JSON.parse(await readFile(path.join(f.statusDir, "result.json"), "utf8"));
  assert.equal(report.status, "failed");
});
