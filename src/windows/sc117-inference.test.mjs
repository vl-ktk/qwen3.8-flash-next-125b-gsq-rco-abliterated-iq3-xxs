import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import modelLock from "./sc117-model.lock.json" with { type: "json" };
import { findSc117ReadyRoot, sc117InferencePlan, sc117ResourceBudget,
  sc117MobileServeConfig, sc117ServeConfig, saveSc117OwnedConfig, strataCommand, testSc117Inference, validateSc117InferenceReady } from "./sc117-inference.mjs";
import { createSc117ManualLifecycle, createSc117StrataEngine } from "./sc117-lifecycle.mjs";
import { strataInstallRoot } from "./strata-installer.mjs";

const id1 = "a".repeat(32), id2 = "b".repeat(32);
const report = (fields = {}) => ({ stdout: JSON.stringify({ schema_version: 1, ok: true, ...fields }) });

async function fixture(t, { ownerProfile = false } = {}) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), "ktk-inference-test-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const modelRoot = path.join(sandbox, "model");
  const strataRoot = ownerProfile ? strataInstallRoot(sandbox) : path.join(sandbox, "strata");
  const make = async (name, data = "fixture") => {
    await mkdir(path.dirname(name), { recursive: true });
    await writeFile(name, data);
  };
  await make(path.join(strataRoot, "ktk-strata-install.json"), JSON.stringify({ schema: 1, status: "ready", version: "0.2.17", engine: { backend: "cuda" } }));
  await make(path.join(modelRoot, "ktk-sc117-install.json"), JSON.stringify({ schema: 1, status: "ready", revision: modelLock.revision, quantization: "IQ3_XXS", nonce: "d".repeat(32) }));
  await make(path.join(strataRoot, "terminal", "0.1.63", "python", "python.exe"));
  await make(path.join(strataRoot, "terminal", "0.1.63", "strata.py"));
  await make(path.join(strataRoot, "terminal", "0.1.63", "data", "expert-profile.bin"), await readFile(new URL("./fixtures/strata-0.1.63-expert-profile.bin", import.meta.url)));
  for (const file of modelLock.files) await make(file.path.startsWith("IQ3_XXS/")
    ? path.join(modelRoot, ...file.path.split("/")) : path.join(modelRoot, "mtp", "rt", path.basename(file.path)));
  for (const file of ["native_experts.txt", "index.txt", "dense.bin", "tokenizer/vocab.json", "tokenizer/chat_template.jinja"])
    await make(path.join(modelRoot, "pack", file));
  return { modelRoot, strataRoot, sandbox };
}

test("Windows mobile adapter migrates the old config and only unlocks a failed start after confirmed stop", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t, { ownerProfile: true });
  const memoryBytes = 64 * 2 ** 30;
  const configDir = path.join(f.modelRoot, "ktk-runtime");
  const configFile = path.join(configDir, "run-config.json");
  const ready = await validateSc117InferenceReady(f);
  const oldConfig = sc117MobileServeConfig(f.modelRoot, memoryBytes, ready.expertProfile, {}, { legacyKvFlag: true });
  await saveSc117OwnedConfig(configDir, oldConfig);
  for (const { exitCode, after, expected } of [
    { exitCode: 6, after: "stopped", expected: "unloaded" },
    { exitCode: 6, after: "starting", expected: "error" },
    { exitCode: 8, after: "stopped", expected: "error" },
  ]) {
    let statuses = 0;
    const engine = createSc117StrataEngine({ localAppData: f.sandbox, memoryBytes, freedomProfile: true,
      resolveModelRoot: async () => f.modelRoot, invokeCommand: async (_python, [, family, action]) => {
        if (family === "runtime" && action === "status") return report({ profile: "ktk-sc117-iq3xxs", state: ++statuses === 1 ? "stopped" : after });
        if (family === "profile" && action === "list") return report({ profiles: [{ id: "ktk-sc117-iq3xxs" }] });
        if (family === "profile" && action === "show") return report({ profile: { source_config: configFile } });
        if (family === "runtime" && action === "start") {
          const actual = JSON.parse(await readFile(configFile, "utf8"));
          assert.deepEqual(actual, sc117MobileServeConfig(f.modelRoot, memoryBytes, ready.expertProfile));
          throw Object.assign(new Error("engine detail"), { code: exitCode });
        }
        assert.fail("unexpected Strata request");
      } });
    const controller = createSc117ManualLifecycle({ engine });
    await assert.rejects(controller.load({ ownerApproved: true }),
      expected === "unloaded" ? /start_failed_runtime_stopped/ : /start_unconfirmed_manual_attention_required/);
    assert.equal(controller.status().state, expected);
    assert.equal(statuses, exitCode === 8 ? 1 : 2);
  }
});

test("Block D --plan is read-only, loopback, offline and bounded", () => {
  const plan = sc117InferencePlan();
  assert.equal(plan.status, "planned_no_changes");
  assert.equal(plan.endpoint, "http://127.0.0.1:18764");
  assert.deepEqual(plan.concurrency, { parallel: 1, max_queue: 0 });
  const cfg = sc117ServeConfig(path.resolve("fixture"), 64 * 2 ** 30, path.resolve("strata/data/expert-profile.bin"));
  assert.equal(cfg.exe, "component:strata-engine");
  assert.equal(cfg.offline, true);
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.parallel, 1);
  assert.equal(cfg.max_queue, 0);
  assert.equal(cfg.args[cfg.args.indexOf("--resident-budget-gib") + 1], "40");
  assert.equal(cfg.args[cfg.args.indexOf("--vram-reserve-mib") + 1], "2048");
  assert.equal(cfg.args[cfg.args.indexOf("--max-context") + 1], "32768");
  assert.match(cfg.args[cfg.args.indexOf("--ple-gguf") + 1], /00002-of-00002\.gguf$/);
  assert.equal(cfg.model_name, "ktk-sc117-iq3xxs");
  assert.equal(cfg.args.includes("--mtp"), true);
  assert.equal(cfg.args[cfg.args.indexOf("--spec") + 1], "2");
  assert.equal(cfg.args[cfg.args.indexOf("--prefill") + 1], "256");
  assert.equal(cfg.drafting, "mtp");
  assert.equal(cfg.args[cfg.args.indexOf("--expert-profile") + 1], path.resolve("strata/data/expert-profile.bin"));
});

test("memory budget retains RAM headroom even on smaller systems", () => {
  assert.equal(sc117ResourceBudget(48 * 2 ** 30).resident_gib, 24);
  assert.equal(sc117ResourceBudget(64 * 2 ** 30).resident_gib, 40);
  assert.equal(sc117ResourceBudget(128 * 2 ** 30).resident_gib, 40);
  assert.throws(() => sc117ResourceBudget(31 * 2 ** 30), /ram_insufficient/);
  assert.throws(() => sc117ResourceBudget(NaN), /ram_unknown/);
});

test("readiness validates KTK markers and pinned physical files, no weights are read", async t => {
  const f = await fixture(t);
  assert.equal((await validateSc117InferenceReady(f)).modelRoot, f.modelRoot);
  assert.equal(await findSc117ReadyRoot({ roots: [path.join(f.sandbox, "nonexistent"), f.modelRoot] }), f.modelRoot);
  await assert.rejects(findSc117ReadyRoot({ roots: [path.join(f.sandbox, "nonexistent")] }), /model_not_prepared/);
  await writeFile(path.join(f.modelRoot, "ktk-sc117-install.json"), JSON.stringify({ status: "downloading" }));
  await assert.rejects(validateSc117InferenceReady(f), /model_not_ready/);
});

test("vendor current junction is ignored; a linked pinned build is rejected", async t => {
  const f = await fixture(t);
  const terminal = path.join(f.strataRoot, "terminal");
  const build = path.join(terminal, "0.1.63");
  const junction = process.platform === "win32" ? "junction" : "dir";
  await symlink(build, path.join(terminal, "current"), junction);
  assert.equal((await validateSc117InferenceReady(f)).entry, path.join(build, "strata.py"));

  await rm(path.join(terminal, "current"));
  await rm(build, { recursive: true });
  await symlink(path.join(f.modelRoot, "pack"), build, junction);
  await assert.rejects(validateSc117InferenceReady(f), /strata_terminal_incomplete/);
});

test("symlinked model shard rejected without running the engine", async t => {
  const f = await fixture(t);
  const shard = path.join(f.modelRoot, ...modelLock.files[0].path.split("/"));
  await rm(shard);
  await symlink(path.join(f.modelRoot, "pack", "dense.bin"), shard);
  await assert.rejects(validateSc117InferenceReady(f), /file_missing_or_untrusted/);
});

test("never start without local approval and native Windows", async t => {
  const f = await fixture(t);
  const invoke = async () => { throw Error("command should never run"); };
  await assert.rejects(testSc117Inference({ ...f, platform: "win32", arch: "x64", invoke }), /owner_approval_required/);
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "linux", arch: "x64", invoke }), /windows_x64_required/);
});

function runtimeMock({ existing = false, verifyFails = false, ownerChanges = false, stopFails = false,
  alreadyRunning = false, startIncomplete = false } = {}) {
  const calls = [];
  const invoke = async (python, args, options) => {
    const words = args.slice(1);
    calls.push({ words, options });
    assert.equal(path.basename(python), "python.exe");
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.env.STRATA_API_KEY.length, 64);
    const [family, action] = words;
    if (family === "runtime" && action === "status") {
      const n = calls.filter(x => x.words[0] === "runtime" && x.words[1] === "status").length;
      return n === 1 && !alreadyRunning ? report({ state: "stopped" }) : report({ state: "ready", owner_id: ownerChanges ? "c".repeat(32) : id1, instance_id: id2 });
    }
    if (family === "profile" && action === "list") return report({ profiles: existing ? [{ id: "ktk-sc117-iq3xxs" }] : [] });
    if (family === "profile" && action === "create") return report({ profile: { id: "ktk-sc117-iq3xxs" } });
    if (family === "profile" && action === "show") return report({ profile: { source_config: "wrong" } });
    if (family === "runtime" && action === "start") return startIncomplete ? report({ state: "starting" }) : report({ state: "ready", owner_id: id1, instance_id: id2 });
    if (family === "runtime" && action === "verify") return verifyFails ? report({ readiness_state: "unloaded" }) : report({ readiness_state: "generation_ready" });
    if (family === "runtime" && action === "stop") return report({ state: stopFails ? "failed" : "stopped" });
    throw Error("Unexpected CLI invocation: " + words.join(" "));
  };
  return { invoke, calls };
}

test("offline mocked lifecycle: prepare config, start, own, health, inference, exact-stop", async t => {
  const f = await fixture(t), mock = runtimeMock();
  const requests = [];
  const fetchImpl = async (url, opts) => {
    requests.push({ url, opts });
    if (url.endsWith("/health")) return new Response(JSON.stringify({ loaded: true }), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "готово" } }] }), { status: 200 });
  };
  const result = await testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock, fetchImpl });
  assert.equal(result.status, "inference_verified_and_stopped");
  assert.equal(result.inference_tested, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "http://127.0.0.1:18764/health");
  assert.equal(requests[1].url, "http://127.0.0.1:18764/v1/chat/completions");
  assert.equal(requests[1].opts.method, "POST");
  const probe = JSON.parse(requests[1].opts.body);
  assert.equal(probe.max_tokens, 128);
  assert.equal(probe.reasoning_effort, "none");
  assert.deepEqual(probe.chat_template_kwargs, { enable_thinking: false });
  const started = mock.calls.find(x => x.words.slice(0, 2).join(" ") === "runtime start");
  assert.equal(started.words.includes("--wait"), true);
  const stop = mock.calls.at(-1);
  assert.deepEqual(stop.words, ["runtime", "stop", "--profile", "ktk-sc117-iq3xxs", "--if-owner-id", id1, "--if-instance-id", id2, "--wait", "120", "--output", "json"]);
  const cfg = JSON.parse(await readFile(path.join(f.modelRoot, "ktk-runtime", "run-config.json"), "utf8"));
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.offline, true);
  assert.equal(cfg.args.includes("--native"), true);
});

test("200 with reasoning-only content is not a successful answer and stops the exact instance", async t => {
  const f = await fixture(t), mock = runtimeMock();
  const fetchImpl = async url => new Response(JSON.stringify(url.endsWith("/health")
    ? { loaded: true }
    : { choices: [{ finish_reason: "length", message: { content: "", reasoning_content: "partial reasoning" } }] }),
    { status: 200 });
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64",
    memoryBytes: 64 * 2 ** 30, ...mock, fetchImpl }), /sc117_runtime_inference_empty/);
  assert.equal(mock.calls.at(-1).words[1], "stop");
});

test("failed generation still stops the exact owned instance", async t => {
  const f = await fixture(t), mock = runtimeMock({ verifyFails: true });
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock }), /generation_not_ready/);
  assert.equal(mock.calls.at(-1).words[1], "stop");
});

test("changed runtime identity blocks requests and stops only original identity", async t => {
  const f = await fixture(t), mock = runtimeMock({ ownerChanges: true });
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock }), /identity_changed/);
  assert.equal(mock.calls.at(-1).words[1], "stop");
  assert.equal(mock.calls.at(-1).words.includes(id1), true);
});

test("stop refusal is reported, never falsely claim a clean shutdown", async t => {
  const f = await fixture(t), mock = runtimeMock({ verifyFails: true, stopFails: true });
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock }), /manual_attention_required/);
});

test("unknown previous profile is never overwritten or started", async t => {
  const f = await fixture(t), mock = runtimeMock({ existing: true });
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock }), /existing_profile_unrecognized/);
  assert.equal(mock.calls.some(c => c.words[1] === "start"), false);
  await assert.rejects(readFile(path.join(f.modelRoot, "ktk-runtime", "run-config.json")), /ENOENT/);
});

test("existing active runtime refuses to start or alter its profile", async t => {
  const f = await fixture(t), mock = runtimeMock({ alreadyRunning: true });
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock }), /already_active/);
  assert.equal(mock.calls.length, 1);
});

test("incomplete asynchronous startup is never declared ready", async t => {
  const f = await fixture(t), mock = runtimeMock({ startIncomplete: true });
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock }), /start_unconfirmed_manual_attention_required/);
});

test("failed health reports failure and still stops the owned service", async t => {
  const f = await fixture(t), mock = runtimeMock();
  await assert.rejects(testSc117Inference({ ...f, approved: true, platform: "win32", arch: "x64", memoryBytes: 64 * 2 ** 30, ...mock,
    fetchImpl: async () => new Response(JSON.stringify({ loaded: false })) }), /health_failed/);
  assert.equal(mock.calls.at(-1).words[1], "stop");
});

test("Strata response must be valid JSON and indicate success", async () => {
  const run = async invoke => strataCommand({ python: "python.exe", entry: "strata.py", cwd: ".", env: {}, args: ["runtime", "status"], invoke });
  await assert.rejects(run(async () => ({ stdout: "oops" })), /invalid_response/);
  await assert.rejects(run(async () => report({ ok: false })), /command_rejected/);
  await assert.rejects(run(async () => { throw Error("failed"); }), /command_failed/);
});

test("exact legacy native config migrates only explicitly, preserving rollback and refusing edits", async t => {
  const f = await fixture(t), dir = path.join(f.modelRoot, "ktk-runtime");
  const config = sc117ServeConfig(f.modelRoot, 64 * 2 ** 30, path.join(f.strataRoot, "terminal", "0.1.63", "data", "expert-profile.bin"));
  const legacy = { ...config, args: config.args.filter((_arg, index, args) =>
    !["--spec", "--prefill", "--expert-profile"].includes(args[index]) && !["--spec", "--prefill", "--expert-profile"].includes(args[index - 1]))
    .map((arg, index, args) => args[index - 1] === "--max-context" ? "8192" : arg) };
  delete legacy.drafting;
  const prior = JSON.stringify(legacy, null, 2) + "\n";
  await mkdir(dir);const target = path.join(dir, "run-config.json");await writeFile(target, prior);
  await assert.rejects(saveSc117OwnedConfig(dir, config), /runtime_config_modified/);
  assert.equal(await readFile(target, "utf8"), prior);
  await saveSc117OwnedConfig(dir, config, { migrateLegacy: true });
  assert.equal(await readFile(path.join(dir, "run-config.pre-native-window.json"), "utf8"), prior);
  assert.deepEqual(JSON.parse(await readFile(target, "utf8")), config);
  await saveSc117OwnedConfig(dir, config, { migrateLegacy: true });
  await writeFile(target, prior + " ");
  await assert.rejects(saveSc117OwnedConfig(dir, config, { migrateLegacy: true }), /runtime_config_modified/);
  assert.equal(await readFile(target, "utf8"), prior + " ");
  await writeFile(target, prior);
  await writeFile(path.join(dir, "run-config.pre-native-window.json"), "foreign backup");
  await assert.rejects(saveSc117OwnedConfig(dir, config, { migrateLegacy: true }), /backup_modified/);
  assert.equal(await readFile(target, "utf8"), prior);
});

test("known 8192-token config safely upgrades to 32768 with an immutable rollback copy", async t => {
  const f = await fixture(t), ready = await validateSc117InferenceReady(f);
  const config = sc117ServeConfig(f.modelRoot, 64 * 2 ** 30, ready.expertProfile);
  const previous = { ...config, args: config.args.map((v, i, args) => args[i - 1] === "--max-context" ? "8192" : v) };
  const old = JSON.stringify(previous, null, 2) + "\n";
  const dir = path.join(f.modelRoot, "ktk-runtime");await mkdir(dir);
  const target = path.join(dir, "run-config.json");await writeFile(target, old);
  await assert.rejects(saveSc117OwnedConfig(dir, config), /runtime_config_modified/);
  await saveSc117OwnedConfig(dir, config, { migrateLegacy: true });
  assert.equal(await readFile(path.join(dir, "run-config.pre-context-upgrade.json"), "utf8"), old);
  assert.deepEqual(JSON.parse(await readFile(target, "utf8")), config);
  await writeFile(target, old + " ");
  await assert.rejects(saveSc117OwnedConfig(dir, config, { migrateLegacy: true }), /runtime_config_modified/);
  await writeFile(target, old);
  await writeFile(path.join(dir, "run-config.pre-context-upgrade.json"), "foreign backup");
  await assert.rejects(saveSc117OwnedConfig(dir, config, { migrateLegacy: true }), /backup_modified/);
  assert.equal(await readFile(target, "utf8"), old);
});

test("resident budget uses the verified shipped 48x512 profile and rejects corruption", async t => {
  const f = await fixture(t);const ready = await validateSc117InferenceReady(f);
  assert.equal(ready.expertProfile, path.join(f.strataRoot, "terminal", "0.1.63", "data", "expert-profile.bin"));
  const config = sc117ServeConfig(f.modelRoot, 64 * 2 ** 30, ready.expertProfile);
  assert.equal(config.args[config.args.indexOf("--expert-profile") + 1], ready.expertProfile);
  assert.throws(() => sc117ServeConfig(f.modelRoot, 64 * 2 ** 30, "relative.bin"), /expert_profile_invalid/);
  const original = await readFile(ready.expertProfile);original[100] ^= 1;await writeFile(ready.expertProfile, original);
  await assert.rejects(validateSc117InferenceReady(f), /expert_profile_unverified/);
});

test(".55 config adds only the pinned profile with its own rollback backup", async t => {
  const f = await fixture(t);const ready = await validateSc117InferenceReady(f);
  const config = sc117ServeConfig(f.modelRoot, 64 * 2 ** 30, ready.expertProfile);
  const previous = { ...config, args: config.args.filter((_arg, index, args) => args[index] !== "--expert-profile" && args[index - 1] !== "--expert-profile")
    .map((arg, index, args) => args[index - 1] === "--max-context" ? "8192" : arg) };
  const old = JSON.stringify(previous, null, 2) + "\n";
  const dir = path.join(f.modelRoot, "ktk-runtime");await mkdir(dir);
  await writeFile(path.join(dir, "run-config.json"), old);
  await writeFile(path.join(dir, "run-config.pre-native-window.json"), "existing older backup");
  await saveSc117OwnedConfig(dir, config, { migrateLegacy: true });
  assert.equal(await readFile(path.join(dir, "run-config.pre-expert-profile.json"), "utf8"), old);
  assert.equal(await readFile(path.join(dir, "run-config.pre-native-window.json"), "utf8"), "existing older backup");
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, "run-config.json"), "utf8")), config);
});
