import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { requireStrataTerminal, strataInstallRoot } from "./strata-installer.mjs";
import modelLock from "./sc117-model.lock.json" with { type: "json" };
import { validateSc117Lock } from "./sc117-model.mjs";

const execFileAsync = promisify(execFile);
const PROFILE = "ktk-sc117-iq3xxs";
const PORT = 18764;
const ID = /^[0-9a-f]{32}$/;
const fail = code => { throw Object.assign(new Error(code), { code }); };

// A source-only stage until Block E connects all stages to one local GUI.
export function sc117InferencePlan() {
  return {
    status: "planned_no_changes", model: "SC117 IQ3_XXS", runtime: "Strata 0.2.17",
    endpoint: `http://127.0.0.1:${PORT}`, concurrency: { parallel: 1, max_queue: 0 },
    gpu_reserve_mib: 2048, context_tokens: 32768,
    memory: "min(40 GiB, floor(physical_ram_gib) - 24 GiB); minimum 8 GiB",
    workflow: ["require_completed_ktk_strata_and_sc117", "create_owned_profile_if_absent", "start_owned_local_runtime", "verify_ownership_health_and_generation", "stop_exact_owned_instance"],
    permissions: "interactive_windows_user_and_explicit_local_installer_approval_only",
    note: "No inference is run by --plan. The existing Setup.exe does not invoke this stage until Block E.",
  };
}

export function sc117ResourceBudget(totalMemoryBytes) {
  if (!Number.isSafeInteger(totalMemoryBytes) || totalMemoryBytes <= 0) fail("sc117_ram_unknown");
  const totalGiB = Math.floor(totalMemoryBytes / 2 ** 30);
  const residentGiB = Math.min(40, totalGiB - 24);
  if (residentGiB < 8) fail("sc117_ram_insufficient_for_conservative_profile");
  return { total_gib: totalGiB, resident_gib: residentGiB, vram_reserve_mib: 2048, context_tokens: 32768 };
}

// Runtime understands component:strata-engine and selects the locally verified
// signed CUDA component, never an executable downloaded from the model repo.
export function sc117ServeConfig(root, memoryBytes, expertProfile) {
  validateSc117Lock();
  if (!path.isAbsolute(root)) fail("sc117_model_root_invalid");
  if (typeof expertProfile !== "string" || !path.isAbsolute(expertProfile)) fail("sc117_expert_profile_invalid");
  const budget = sc117ResourceBudget(memoryBytes);
  const first = path.join(root, ...modelLock.files[0].path.split("/"));
  const second = path.join(root, ...modelLock.files[1].path.split("/"));
  const pack = path.join(root, "pack");
  return {
    exe: "component:strata-engine", backend: "cuda", cwd: root,
    args: ["--pack", pack, "--native", first, "--ple-gguf", second,
      "--mtp", path.join(root, "mtp", "rt"),
      // Native IQ packs require a verify window >=2; CUDA defaults to 0.
      // Keep prompt buffers bounded rather than relying on setup's tuning.
      "--spec", "2", "--prefill", "256",
      // --resident-budget-gib enables resident CPU experts. The engine
      // requires this static ranking even before it initializes CUDA.
      "--expert-profile", expertProfile,
      "--resident-budget-gib", String(budget.resident_gib),
      "--vram-reserve-mib", String(budget.vram_reserve_mib),
      "--max-context", String(budget.context_tokens)],
    tokenizer: path.join(pack, "tokenizer"), model_name: PROFILE,
    log: path.join(root, "ktk-runtime", "strata.log"),
    host: "127.0.0.1", port: PORT, parallel: 1, max_queue: 0,
    offline: true, drafting: "mtp",
  };
}

// Dedicated mobile profile. Limits here describe the pinned engine/model or
// actual installed resources; no character, message or answer quota is added.
// 262144 is the trained window documented by Strata v0.2.17. Hardware stability
// at that window still requires owner-approved acceptance on the target PC.
export function sc117MobileServeConfig(root, memoryBytes, expertProfile, options = {}, { legacyKvFlag = false } = {}) {
  const defaults = { context_tokens: 262144, kv: "int8", kv_streaming: "on",
    resident_gib: sc117ResourceBudget(memoryBytes).resident_gib, vram_reserve_mib: 2048,
    cpu_workers: 0, prefill: 256, spec: 2 };
  if (!options || typeof options !== "object" || Array.isArray(options) ||
      Object.keys(options).some(key => !Object.hasOwn(defaults, key))) fail("sc117_runtime_options_invalid");
  const value = { ...defaults, ...options };
  const integer = (key, min, max) => Number.isSafeInteger(value[key]) && value[key] >= min && value[key] <= max;
  if (!integer("context_tokens", 1, 262144) || !["int8", "k8v4", "q4_0"].includes(value.kv) ||
      !["on", "off", "auto"].includes(value.kv_streaming) ||
      !integer("resident_gib", 1, Math.floor(memoryBytes / 2 ** 30)) ||
      !integer("vram_reserve_mib", 0, Number.MAX_SAFE_INTEGER) ||
      !integer("cpu_workers", 0, os.availableParallelism()) ||
      !integer("prefill", 1, 262144) || !integer("spec", 2, Number.MAX_SAFE_INTEGER)) fail("sc117_runtime_options_invalid");
  const config = sc117ServeConfig(root, memoryBytes, expertProfile);
  const replacements = { "--max-context": value.context_tokens, "--resident-budget-gib": value.resident_gib,
    "--vram-reserve-mib": value.vram_reserve_mib, "--prefill": value.prefill, "--spec": value.spec };
  config.args = config.args.map((item, i, args) => Object.hasOwn(replacements, args[i - 1]) ? String(replacements[args[i - 1]]) : item);
  config.args.push("--kv", value.kv);
  // Strata 0.2.17 setup takes --kv-streaming, but the native engine takes
  // --kv-resident. Match setup's IQ3_XXS threshold and resident window.
  const kvCellBytes = { int8: 1056, k8v4: 816, q4_0: 576 }[value.kv];
  const autoMinRam = 42.9 + 10 + value.context_tokens * 13 * kvCellBytes / 1e9;
  if (legacyKvFlag) config.args.push("--kv-streaming", value.kv_streaming);
  else if (value.context_tokens >= 65536 && (value.kv_streaming === "on" ||
    (value.kv_streaming === "auto" && memoryBytes / 2 ** 30 >= autoMinRam))) {
    config.args.push("--kv-resident", "32768");
  }
  if (value.cpu_workers) config.args.push("--pool-workers", String(value.cpu_workers));
  // Disable content-rewriting/reply-shortening heuristics in the pinned server.
  return { ...config, answer_room: false, repeat_stop_tokens: 0,
    reasoning_budget_tokens: 0, reasoning_close_retry: false, reasoning_loop_recovery: false,
    tool_call_recovery: false, fit_max_tokens: false };
}

async function requiredFile(file) {
  const info = await lstat(file).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink() || info.size === 0) fail("sc117_inference_file_missing_or_untrusted");
}
async function requiredDir(dir) {
  const info = await lstat(dir).catch(() => null);
  if (!info || !info.isDirectory() || info.isSymbolicLink()) fail("sc117_inference_directory_missing_or_untrusted");
}
async function jsonFile(file) {
  await requiredFile(file);
  try { return JSON.parse(await readFile(file, "utf8")); } catch { fail("sc117_inference_marker_invalid"); }
}

export async function findSc117ReadyRoot({ roots = ["D:\\KTK\\Models\\SC117-IQ3_XXS", "C:\\KTK\\Models\\SC117-IQ3_XXS"] } = {}) {
  for (const root of roots) {
    const exists = await lstat(path.join(root, "ktk-sc117-install.json")).catch(() => null);
    if (exists) return root;
  }
  fail("sc117_model_not_prepared");
}

export async function validateSc117InferenceReady({ modelRoot, strataRoot }) {
  validateSc117Lock();
  if (!path.isAbsolute(modelRoot) || !path.isAbsolute(strataRoot)) fail("sc117_inference_path_invalid");
  const strata = await jsonFile(path.join(strataRoot, "ktk-strata-install.json"));
  if (strata.schema !== 1 || strata.status !== "ready" || strata.version !== "0.2.17" || strata.engine?.backend !== "cuda") fail("sc117_strata_not_ready");
  const model = await jsonFile(path.join(modelRoot, "ktk-sc117-install.json"));
  if (model.schema !== 1 || model.status !== "ready" || model.quantization !== "IQ3_XXS" || model.revision !== modelLock.revision || !ID.test(model.nonce ?? "")) fail("sc117_model_not_ready");
  const { python, entry } = await requireStrataTerminal(strataRoot);
  const profileDirectory = path.join(path.dirname(entry), "data");
  await requiredDir(profileDirectory);
  const expertProfile = path.join(profileDirectory, "expert-profile.bin");
  await requiredFile(expertProfile);
  const profileInfo = await lstat(expertProfile);
  if (profileInfo.size !== 196632) fail("sc117_expert_profile_unverified");
  const profileBytes = await readFile(expertProfile);
  // Shipped data/expert-profile.bin in the pinned 0.1.63 Control ZIP
  // SHA-256 2d7cb26aa0c36db65e0d71eafa048227a4098c4b0dd70423d507cdf8f7cba44d.
  if (createHash("sha256").update(profileBytes).digest("hex") !== "8f59b4aa8873209dff11c11e37bcda9529a1335b724a1afeea37bf6388975baf" ||
      profileBytes.toString("ascii", 0, 4) !== "STRP" ||
      [1, 48, 512, 24576, 24576].some((value, index) => profileBytes.readUInt32LE(4 + index * 4) !== value))
    fail("sc117_expert_profile_unverified");
  for (const dir of [modelRoot, path.join(modelRoot, "IQ3_XXS"), path.join(modelRoot, "mtp"), path.join(modelRoot, "mtp", "rt"),
    path.join(modelRoot, "pack"), path.join(modelRoot, "pack", "tokenizer")]) await requiredDir(dir);
  for (const file of [...modelLock.files.map(f => f.path.startsWith("IQ3_XXS/")
      ? path.join(modelRoot, ...f.path.split("/")) : path.join(modelRoot, "mtp", "rt", path.basename(f.path))),
    ...["native_experts.txt", "index.txt", "dense.bin", "tokenizer/vocab.json", "tokenizer/chat_template.jinja"].map(f => path.join(modelRoot, "pack", f))]) await requiredFile(file);
  return { modelRoot, strataRoot, python, entry, expertProfile };
}

// We do not inherit a broad environment containing unrelated secrets. A fresh
// ephemeral API key protects this session even though it is loopback-only.
function pythonEnvironment(strataRoot, apiKey) {
  const sys = process.env.SystemRoot || "C:\\Windows";
  return { SystemRoot: sys, WINDIR: sys, PATH: `${path.win32.join(sys, "System32")};${sys}`,
    LOCALAPPDATA: process.env.LOCALAPPDATA ?? "", USERPROFILE: process.env.USERPROFILE ?? "",
    TEMP: process.env.TEMP ?? "", TMP: process.env.TMP ?? "",
    STRATA_DATA_DIR: strataRoot, STRATA_HOME: path.join(strataRoot, "home"),
    STRATA_API_KEY: apiKey, PYTHONUTF8: "1", PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONHOME: "", PYTHONPATH: "" };
}

export async function strataCommand({ python, entry, cwd, env, args, invoke = execFileAsync, timeout = 30000, allowStaleStatus = false }) {
  let result;
  try { result = await invoke(python, [entry, ...args], { cwd, env, windowsHide: true, shell: false,
    timeout, maxBuffer: 1024 * 1024, encoding: "utf8" }); }
  catch (error) {
    const commandExitCode = Number.isInteger(error?.code) && !error.killed && !error.signal ? error.code : null;
    // Only the pinned read-only status command has this documented nonzero JSON result.
    if (allowStaleStatus && commandExitCode === 6 &&
        JSON.stringify(args) === JSON.stringify(["runtime", "status", "--profile", PROFILE, "--output", "json"])) {
      let status;
      try { status = JSON.parse(error.stdout); } catch { /* fail closed below */ }
      if (status?.schema_version === 1 && status.ok === false && status.profile === PROFILE &&
          status.state === "stale" && status.error === "owner_host_lost" && status.exit_code === 6) return status;
    }
    throw Object.assign(new Error("sc117_strata_command_failed"), { code: "sc117_strata_command_failed", commandExitCode });
  }
  if (result?.exitCode && result.exitCode !== 0) fail("sc117_strata_command_failed");
  let data;
  try { data = JSON.parse(result.stdout); } catch { fail("sc117_strata_invalid_response"); }
  if (data?.schema_version !== 1 || data.ok !== true) fail("sc117_strata_command_rejected");
  return data;
}

async function saveOwnedConfig(dir, config, { migrateLegacy = false, recognizedPrevious = null } = {}) {
  const parent = path.dirname(dir);
  await requiredDir(parent);
  const current = await lstat(dir).catch(error => error?.code === "ENOENT" ? null : fail("sc117_runtime_dir_unavailable"));
  if (!current) await mkdir(dir);
  else if (!current.isDirectory() || current.isSymbolicLink()) fail("sc117_runtime_dir_untrusted");
  const target = path.join(dir, "run-config.json");
  const expected = JSON.stringify(config, null, 2) + "\n";
  try { await writeFile(target, expected, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (error?.code !== "EEXIST") fail("sc117_runtime_config_unavailable");
    await requiredFile(target);
    const actual = await readFile(target, "utf8");
    if (actual !== expected) {
      // Only our exact pre-.55 or .55-.57 template may be migrated, and only after the
      // caller observed stopped and verified the profile's source path.
      const without = (args, names) => args.filter((_arg, index) => !names.includes(args[index]) && !names.includes(args[index - 1]));
      // .61 and earlier had an overly small 8192-token context. Migrate only
      // the exact known previous templates after verifying the runtime stopped.
      // Never alter a user-modified profile or overwrite a different backup.
      const oldContext = { ...config, args: config.args.map((value, index, args) =>
        args[index - 1] === "--max-context" ? "8192" : value) };
      const contextMatch = actual === JSON.stringify(oldContext, null, 2) + "\n";
      const previous = { ...oldContext, args: without(oldContext.args, ["--expert-profile"]) };
      const legacy = { ...previous, args: without(previous.args, ["--spec", "--prefill"]) };
      delete legacy.drafting;
      const previousMatch = actual === JSON.stringify(previous, null, 2) + "\n";
      const legacyMatch = actual === JSON.stringify(legacy, null, 2) + "\n";
      const recognizedMatch = recognizedPrevious && actual === JSON.stringify(recognizedPrevious, null, 2) + "\n";
      if (!migrateLegacy || (!contextMatch && !previousMatch && !legacyMatch && !recognizedMatch)) fail("sc117_runtime_config_modified");
      const backup = path.join(dir, recognizedMatch ? "run-config.pre-" + createHash("sha256").update(actual).digest("hex") + ".json" : contextMatch ? "run-config.pre-context-upgrade.json" :
        previousMatch ? "run-config.pre-expert-profile.json" : "run-config.pre-native-window.json");
      try { await writeFile(backup, actual, { flag: "wx", mode: 0o600 }); }
      catch (error) {
        if (error?.code !== "EEXIST") fail("sc117_runtime_config_backup_failed");
        await requiredFile(backup);
        if (await readFile(backup, "utf8") !== actual) fail("sc117_runtime_config_backup_modified");
      }
      const temporary = path.join(dir, ".run-config-" + randomBytes(16).toString("hex") + ".tmp");
      await writeFile(temporary, expected, { flag: "wx", mode: 0o600 });
      try {
        await requiredFile(target);
        if (await readFile(target, "utf8") !== actual) fail("sc117_runtime_config_modified");
        await rename(temporary, target);
      } finally { await unlink(temporary).catch(error => { if (error?.code !== "ENOENT") throw error; }); }
    }
  }
  return target;
}

// Shared by the future explicitly controlled user-session runtime. Exporting
// these helpers does not add an MCP command or start a model.
export { pythonEnvironment as sc117PythonEnvironment, saveOwnedConfig as saveSc117OwnedConfig };

function ownedIdentity(doc) {
  if (doc?.state !== "ready" || !ID.test(doc.owner_id ?? "") || !ID.test(doc.instance_id ?? "")) fail("sc117_runtime_not_owned_or_ready");
  return { ownerId: doc.owner_id, instanceId: doc.instance_id };
}

export async function testSc117Inference({ approved = false, platform = process.platform, arch = process.arch,
  localAppData = process.env.LOCALAPPDATA, modelRoot = null, strataRoot = null,
  memoryBytes = os.totalmem(), invoke = execFileAsync, fetchImpl = fetch,
  getModelRoot = findSc117ReadyRoot, onStage = null } = {}) {
  if (!approved) fail("sc117_inference_owner_approval_required");
  if (platform !== "win32" || arch !== "x64") fail("sc117_inference_windows_x64_required");
  const roots = { modelRoot: modelRoot ?? await getModelRoot(), strataRoot: strataRoot ?? strataInstallRoot(localAppData) };
  const prepared = await validateSc117InferenceReady(roots);
  const config = sc117ServeConfig(prepared.modelRoot, memoryBytes, prepared.expertProfile);
  const cwd = path.dirname(prepared.entry);
  const apiKey = randomBytes(32).toString("hex");
  const env = pythonEnvironment(prepared.strataRoot, apiKey);
  const command = async (args, timeout) => strataCommand({ ...prepared, cwd, env, args, timeout, invoke });
  const before = await command(["runtime", "status", "--profile", PROFILE, "--output", "json"]);
  if (before.state !== "stopped") fail("sc117_runtime_already_active");
  const configDir = path.join(prepared.modelRoot, "ktk-runtime");
  const configFile = path.join(configDir, "run-config.json");
  const profiles = await command(["profile", "list", "--output", "json"]);
  if (!Array.isArray(profiles.profiles)) fail("sc117_profile_inventory_unavailable");
  if (profiles.profiles.some(p => p.id === PROFILE)) {
    const existing = await command(["profile", "show", PROFILE, "--output", "json"]);
    if (existing.profile?.source_config !== configFile) fail("sc117_existing_profile_unrecognized");
  }
  await saveOwnedConfig(configDir, config, { migrateLegacy: true });
  if (!profiles.profiles.some(p => p.id === PROFILE))
    await command(["profile", "create", PROFILE, "--from-config", configFile, "--output", "json"]);

  let identity;
  try {
    if (onStage) await onStage("starting");
    const started = await command(["runtime", "start", "--profile", PROFILE, "--die-with-pid", String(process.pid), "--wait", "900", "--shutdown-timeout", "30", "--output", "json"], 950000);
    identity = ownedIdentity(started);
  } catch {
    // If startup timed out after spawning a detached runtime, we must not
    // guess which process owns it. Block E must surface manual recovery.
    fail("sc117_runtime_start_unconfirmed_manual_attention_required");
  }
  let testError = null;
  let answer = null;
  try {
    if (onStage) await onStage("verifying");
    const current = await command(["runtime", "status", "--profile", PROFILE, "--output", "json"]);
    const owner = ownedIdentity(current);
    if (owner.ownerId !== identity.ownerId || owner.instanceId !== identity.instanceId) fail("sc117_runtime_identity_changed");
    const verified = await command(["runtime", "verify", "--profile", PROFILE,
      "--if-owner-id", identity.ownerId, "--if-instance-id", identity.instanceId, "--wait", "180", "--output", "json"], 210000);
    if (verified.readiness_state !== "generation_ready") fail("sc117_runtime_generation_not_ready");
    const origin = `http://127.0.0.1:${PORT}`;
    const headers = { Authorization: `Bearer ${apiKey}` };
    const health = await fetchImpl(`${origin}/health`, { headers, signal: AbortSignal.timeout(15000) });
    if (!health.ok || (await health.json())?.loaded !== true) fail("sc117_runtime_health_failed");
    const response = await fetchImpl(`${origin}/v1/chat/completions`, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ model: PROFILE, messages: [{ role: "user", content: "Ответь одним словом: готово" }], max_tokens: 128, reasoning_effort: "none", chat_template_kwargs: { enable_thinking: false }, stream: false }),
      signal: AbortSignal.timeout(180000),
    });
    if (!response.ok) fail("sc117_runtime_inference_failed");
    const completion = await response.json();
    answer = completion?.choices?.[0]?.message?.content;
    if (typeof answer !== "string" || answer.trim().length === 0) fail("sc117_runtime_inference_empty");
  } catch (error) { testError = error; }

  // Always stop our exact owner+instance after testing. Never stop an unknown
  // or newly replaced server. The engine is drained by Strata's own runtime.
  let stopped;
  try {
    if (onStage) await onStage("stopping");
    stopped = await command(["runtime", "stop", "--profile", PROFILE,
      "--if-owner-id", identity.ownerId, "--if-instance-id", identity.instanceId, "--wait", "120", "--output", "json"], 150000);
    if (stopped.state !== "stopped") fail("sc117_runtime_stop_unconfirmed");
  } catch { fail("sc117_runtime_stop_unconfirmed_manual_attention_required"); }
  if (testError) throw testError;
  if (onStage) await onStage("verified");
  return { status: "inference_verified_and_stopped", model: PROFILE, endpoint: `127.0.0.1:${PORT}`,
    health: "loaded", generation: "verified", response_received: Boolean(answer), inference_tested: true };
}
