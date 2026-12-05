import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { strataInstallRoot } from "./strata-installer.mjs";
import { findSc117ReadyRoot, sc117ServeConfig, sc117MobileServeConfig, sc117PythonEnvironment,
  saveSc117OwnedConfig, strataCommand, validateSc117InferenceReady } from "./sc117-inference.mjs";

const invoke = promisify(execFile);
const PROFILE = "ktk-sc117-iq3xxs";
const ID = /^[a-f0-9]{32}$/;
const ORIGIN = "http://127.0.0.1:18764";
const fail = code => { throw Object.assign(new Error(code), { code }); };

function identity(result) {
  if (result?.state !== "ready" || !ID.test(result.owner_id ?? "") || !ID.test(result.instance_id ?? "")) {
    fail("sc117_lifecycle_identity_unconfirmed");
  }
  return { ownerId: result.owner_id, instanceId: result.instance_id };
}

// This controller must live in a dedicated, non-elevated original-user
// process. Construction, status and generation NEVER start or load a model.
// Only the local owner controls call load()/unload().
export function createSc117ManualLifecycle({ engine } = {}) {
  if (!engine || ["start", "verify", "generate", "stop"].some(key => typeof engine[key] !== "function")) {
    fail("sc117_lifecycle_engine_missing");
  }
  let state = "unloaded";
  let handle = null;
  let active = 0;
  let wakeDrain = null;
  let lastError = null;
  let stopPromise = null;
  const status = () => ({ state, model_loaded: state === "unloaded" ? false :
    ["loaded", "busy", "draining"].includes(state) ? true : "unknown",
    active_requests: active, ...(lastError ? { error: lastError } : {}) });

  const load = async ({ ownerApproved = false, runtimeOptions } = {}) => {
    if (ownerApproved !== true) fail("sc117_lifecycle_owner_approval_required");
    if (state !== "unloaded") fail("sc117_lifecycle_load_not_allowed");
    state = "loading";
    lastError = null;
    try {
      handle = await engine.start(runtimeOptions);
      if (!handle || !ID.test(handle.ownerId ?? "") || !ID.test(handle.instanceId ?? "")) {
        // Startup may have happened, but ownership is unproven: do not
        // guess a process to stop or claim that it is unloaded.
        handle = null;
        fail("sc117_lifecycle_start_unconfirmed_manual_attention_required");
      }
      await engine.verify(handle);
      state = "loaded";
      return status();
    } catch (error) {
      const code = error?.code ?? "sc117_lifecycle_load_failed";
      if (handle) {
        try {
          if ((await engine.stop(handle))?.state !== "stopped") fail("sc117_lifecycle_cleanup_unconfirmed");
          handle = null; state = "unloaded";
        }
        catch { state = "error"; lastError = "sc117_lifecycle_cleanup_unconfirmed_manual_attention_required";
          fail(lastError); }
      } else state = error?.runtimeNotStarted ? "unloaded" : "error";
      lastError = code;
      throw error;
    }
  };

  const generate = async ({ prompt, messages, parameters = {}, onDelta, signal } = {}) => {
    const conversation = messages ?? [{ role: "user", content: prompt }];
    if (!Array.isArray(conversation) || conversation.length < 1 ||
        conversation.some(message =>
          !message || Object.keys(message).sort().join() !== "content,role" ||
          !["user", "assistant", "system"].includes(message.role) ||
          typeof message.content !== "string")) {
      fail("sc117_lifecycle_prompt_invalid");
    }
    if (state === "unloaded") fail("model_not_loaded");
    if (state !== "loaded") fail("sc117_lifecycle_generation_unavailable");
    state = "busy";
    active = 1;
    try { return await engine.generate(handle, conversation.at(-1).content, conversation, { parameters, onDelta, signal }); }
    finally {
      active = 0;
      if (state === "draining") { const wake = wakeDrain; wakeDrain = null; wake?.(); }
      else if (state === "busy") state = "loaded";
    }
  };

  const unload = ({ ownerApproved = false } = {}) => {
    if (ownerApproved !== true) return Promise.reject(Object.assign(new Error("sc117_lifecycle_owner_approval_required"), { code: "sc117_lifecycle_owner_approval_required" }));
    if (stopPromise) return stopPromise;
    if (!handle || !["loaded", "busy", "error"].includes(state)) return Promise.reject(Object.assign(new Error("sc117_lifecycle_unload_not_allowed"), { code: "sc117_lifecycle_unload_not_allowed" }));
    const wasBusy = active > 0;
    state = wasBusy ? "draining" : "unloading";
    stopPromise = (async () => {
      if (wasBusy) await new Promise(resolve => { wakeDrain = resolve; });
      state = "unloading";
      try {
        const result = await engine.stop(handle);
        if (result?.state !== "stopped") fail("sc117_lifecycle_stop_unconfirmed");
        handle = null;
        lastError = null;
        state = "unloaded";
        return status();
      } catch {
        state = "error";
        lastError = "sc117_lifecycle_stop_unconfirmed_manual_attention_required";
        fail(lastError);
      }
    })().finally(() => { stopPromise = null; });
    return stopPromise;
  };
  return { status, canUnload: () => Boolean(handle) && ["loaded", "busy", "error"].includes(state),
    load, generate, unload, describe: async () => handle && typeof engine.describe === "function"
      ? engine.describe(handle) : { state, model_metadata: "unavailable_until_loaded" } };
}

// Explicit load preflight: never modify a foreign or active profile.
export async function prepareSc117RuntimeProfile(command, configFile) {
  const statusArgs = ["runtime", "status", "--profile", PROFILE, "--output", "json"];
  const before = await command(statusArgs, 30000, true);
  if (before.profile !== PROFILE || !["stopped", "stale"].includes(before.state))
    fail("sc117_lifecycle_runtime_already_active");
  const profiles = await command(["profile", "list", "--output", "json"]);
  if (!Array.isArray(profiles.profiles)) fail("sc117_lifecycle_profile_inventory_invalid");
  const exists = profiles.profiles.some(p => p.id === PROFILE);
  if (exists) {
    const existing = await command(["profile", "show", PROFILE, "--output", "json"]);
    if (existing.profile?.source_config !== configFile) fail("sc117_lifecycle_foreign_profile");
  }
  if (before.state === "stale") {
    if (!exists) fail("sc117_lifecycle_foreign_profile");
    // The pinned Strata CLI attests its own orphaned processes; it never stops a live owner.
    await command(["runtime", "cleanup", "--profile", PROFILE, "--output", "json"], 120000);
    const after = await command(statusArgs, 30000, true);
    if (after.profile !== PROFILE || after.state !== "stopped")
      fail("sc117_lifecycle_runtime_recovery_unconfirmed");
  }
  return profiles;
}

// Real Strata adapter, pinned to the one KTK-owned SC117 profile and loopback.
// No user-chosen paths, commands, ports, models or URLs reach execFile.
export function createSc117StrataEngine({ platform = process.platform, arch = process.arch,
  localAppData = process.env.LOCALAPPDATA, memoryBytes = os.totalmem(),
  resolveModelRoot = findSc117ReadyRoot, invokeCommand = invoke, fetchImpl = fetch,
  freedomProfile = false } = {}) {
  const demandUser = () => {
    if (platform !== "win32" || arch !== "x64" || !localAppData || !path.win32.isAbsolute(localAppData) ||
        /\\Windows\\(?:ServiceProfiles|System32\\config\\systemprofile)/i.test(localAppData)) {
      fail("sc117_lifecycle_interactive_windows_user_required");
    }
  };
  const command = (context, args, timeout = 30000, allowStaleStatus = false) => strataCommand({
    python: context.prepared.python, entry: context.prepared.entry,
    cwd: path.dirname(context.prepared.entry), env: context.env, args, timeout, allowStaleStatus, invoke: invokeCommand,
  });
  return {
    async start(runtimeOptions = {}) {
      let context;
      try {
        demandUser();
        const roots = { modelRoot: await resolveModelRoot(), strataRoot: strataInstallRoot(localAppData) };
        const prepared = await validateSc117InferenceReady(roots);
        const config = freedomProfile ? sc117MobileServeConfig(prepared.modelRoot, memoryBytes, prepared.expertProfile, runtimeOptions)
          : sc117ServeConfig(prepared.modelRoot, memoryBytes, prepared.expertProfile);
        const env = sc117PythonEnvironment(prepared.strataRoot, randomBytes(32).toString("hex"));
        context = { prepared, env };
        const configDir = path.join(prepared.modelRoot, "ktk-runtime");
        const configFile = path.join(configDir, "run-config.json");
        const profiles = await prepareSc117RuntimeProfile((args, timeout, allowStaleStatus) =>
          command(context, args, timeout, allowStaleStatus), configFile);
        let recognizedPrevious = null;
        if (freedomProfile) {
          try {
            const old = JSON.parse(await readFile(configFile, "utf8"));
            const base = sc117ServeConfig(prepared.modelRoot, memoryBytes, prepared.expertProfile);
            if (JSON.stringify(old) === JSON.stringify(base)) recognizedPrevious = base;
            else {
              const get = name => { const i = old.args?.indexOf(name); return i >= 0 ? old.args[i + 1] : undefined; };
              const numeric = { context_tokens: "--max-context", resident_gib: "--resident-budget-gib",
                vram_reserve_mib: "--vram-reserve-mib", cpu_workers: "--pool-workers", prefill: "--prefill", spec: "--spec" };
              const legacyKv = get("--kv-streaming");
              const oldOptions = { kv: get("--kv"), kv_streaming: legacyKv ?? (get("--kv-resident") ? "on" : "off") };
              for (const [key, flag] of Object.entries(numeric)) if (get(flag) !== undefined) oldOptions[key] = Number(get(flag));
              const known = sc117MobileServeConfig(prepared.modelRoot, memoryBytes, prepared.expertProfile, oldOptions,
                { legacyKvFlag: legacyKv !== undefined });
              if (JSON.stringify(old) === JSON.stringify(known)) recognizedPrevious = known;
            }
          } catch (error) { if (error.code !== "ENOENT") fail("sc117_runtime_config_modified"); }
        }
        await saveSc117OwnedConfig(configDir, config, { migrateLegacy: true, recognizedPrevious });
        context.config = config;
        if (!profiles.profiles.some(p => p.id === PROFILE))
          await command(context, ["profile", "create", PROFILE, "--from-config", configFile, "--output", "json"]);
      } catch (error) {
        if (error?.code !== "sc117_lifecycle_runtime_already_active") error.runtimeNotStarted = true;
        throw error;
      }
      let started;
      try { started = await command(context, ["runtime", "start", "--profile", PROFILE, "--die-with-pid", String(process.pid),
        "--wait", "900", "--shutdown-timeout", "30", "--output", "json"], 950000); }
      catch (error) {
        // Exit 8 is Strata's wait timeout: a host may still be starting.
        if (Number.isInteger(error.commandExitCode) && error.commandExitCode !== 8) {
          const after = await command(context, ["runtime", "status", "--profile", PROFILE, "--output", "json"]).catch(() => null);
          if (after?.state === "stopped") {
            throw Object.assign(new Error("sc117_lifecycle_start_failed_runtime_stopped"), {
              code: "sc117_lifecycle_start_failed_runtime_stopped", runtimeNotStarted: true,
            });
          }
        }
        fail("sc117_lifecycle_start_unconfirmed_manual_attention_required");
      }
      return { ...identity(started), context };
    },
    async verify(handle) {
      const current = identity(await command(handle.context, ["runtime", "status", "--profile", PROFILE, "--output", "json"]));
      if (current.ownerId !== handle.ownerId || current.instanceId !== handle.instanceId) fail("sc117_lifecycle_identity_changed");
      const verified = await command(handle.context, ["runtime", "verify", "--profile", PROFILE,
        "--if-owner-id", handle.ownerId, "--if-instance-id", handle.instanceId, "--wait", "180", "--output", "json"], 210000);
      if (verified.readiness_state !== "generation_ready") fail("sc117_lifecycle_generation_not_ready");
      const response = await fetchImpl(`${ORIGIN}/health`, { headers: { Authorization: `Bearer ${handle.context.env.STRATA_API_KEY}` }, redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!response.ok || (await response.json())?.loaded !== true) fail("sc117_lifecycle_health_unconfirmed");
    },
    async describe(handle) {
      const response = await fetchImpl(`${ORIGIN}/props`, { headers: { Authorization: `Bearer ${handle.context.env.STRATA_API_KEY}` },
        redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!response.ok) fail("sc117_lifecycle_metadata_unavailable");
      const props = await response.json();
      // Explicit allowlist: never return environment, credentials or runtime paths.
      return { model: "SC117/Qwen3.8-Flash-Next-GSQ-RCO-abliterated-GGUF", quantization: "IQ3_XXS",
        trained_context_tokens: 262144, hardware_maximum_verified: false,
        active_context_tokens: props.default_generation_settings?.n_ctx,
        default_generation_settings: props.default_generation_settings,
        chat_template: props.chat_template, shell_system_prompt: null,
        freedom_profile: freedomProfile,
        runtime_flags: handle.context.config?.args.filter((_value, i, args) =>
          !["--pack", "--native", "--ple-gguf", "--mtp", "--expert-profile"].includes(args[i]) &&
          !["--pack", "--native", "--ple-gguf", "--mtp", "--expert-profile"].includes(args[i - 1])) };
    },
    async generate(handle, _prompt, messages, { parameters = {}, onDelta, signal } = {}) {
      // Only inference values cross this boundary; URLs, paths and commands never do.
      const supported = new Set(["temperature", "top_p", "top_k", "min_p", "repeat_penalty",
        "presence_penalty", "frequency_penalty", "penalty_last_n", "seed", "max_tokens"]);
      if (!parameters || typeof parameters !== "object" || Array.isArray(parameters) ||
          Object.entries(parameters).some(([key, value]) => !supported.has(key) ||
            typeof value !== "number" || !Number.isFinite(value))) fail("sc117_lifecycle_parameters_invalid");
      const response = await fetchImpl(`${ORIGIN}/v1/chat/completions`, { method: "POST",
        headers: { Authorization: `Bearer ${handle.context.env.STRATA_API_KEY}`, "Content-Type": "application/json" },
        // Do not cap the combined reasoning + answer at 256 tokens. Strata's
        // documented default answer-room protection retains final response space.
        body: JSON.stringify({ model: PROFILE, messages, max_tokens: -1, ...parameters, stream: Boolean(onDelta) }),
        redirect: "error", ...(signal ? { signal } : {}) });
      if (!response.ok) {
        if (response.status === 400) {
          const error = await response.json().catch(() => ({}));
          const code = error?.error?.code, message = error?.error?.message;
          if (code === "context_length_exceeded" ||
              (typeof message === "string" && message.startsWith("request exceeds the context window:"))) {
            fail("sc117_lifecycle_context_exhausted");
          }
        }
        fail("sc117_lifecycle_generation_failed");
      }
      let answer, reasoning = "", finishReason, usage, timings;
      if (onDelta) {
        answer = "";
        const decoder = new TextDecoder();
        let pending = "", complete = false;
        const event = async line => {
          if (!line.startsWith("data:")) return;
          const data = line.slice(5).trim();
          if (data === "[DONE]") { complete = true; return; }
          const value = JSON.parse(data);
          if (value.error) fail("sc117_lifecycle_generation_failed");
          const choice = value.choices?.[0];
          const text = choice?.delta?.content ?? "";
          const thought = choice?.delta?.reasoning_content ?? "";
          if (typeof text !== "string" || typeof thought !== "string") fail("sc117_lifecycle_stream_invalid");
          answer += text; reasoning += thought;
          if (text || thought) await onDelta({ text, reasoning: thought });
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          if (value.usage) usage = value.usage;
          if (value.timings) timings = value.timings;
        };
        for await (const chunk of response.body) {
          pending += decoder.decode(chunk, { stream: true });
          let at;
          while ((at = pending.indexOf("\n")) >= 0) {
            await event(pending.slice(0, at).replace(/\r$/, ""));
            pending = pending.slice(at + 1);
          }
        }
        pending += decoder.decode();
        if (pending) await event(pending);
        if (!complete && !finishReason) fail("sc117_lifecycle_stream_interrupted");
      } else {
        const value = await response.json();
        answer = value?.choices?.[0]?.message?.content;
        reasoning = value?.choices?.[0]?.message?.reasoning_content ?? "";
        finishReason = value?.choices?.[0]?.finish_reason;
        usage = value?.usage;
        timings = value?.timings;
      }
      if (typeof answer !== "string" || !answer.trim()) fail("sc117_lifecycle_generation_empty");
      let observation;
      try {
        const status = await fetchImpl(`${ORIGIN}/v1/status`, { headers: { Authorization: `Bearer ${handle.context.env.STRATA_API_KEY}` },
          redirect: "error", signal: AbortSignal.timeout(10000) });
        if (status.ok) {
          const info = await status.json();
          const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
          observation = { engine_version: typeof info.engine === "string" && /^[0-9.]{1,24}$/.test(info.engine) ? info.engine : null,
            gpu_name: typeof info.machine?.gpu?.name === "string" ? info.machine.gpu.name.slice(0, 96) : null,
            gpu_used_mib: finite(info.machine?.gpu?.used_mib), gpu_total_mib: finite(info.machine?.gpu?.total_mib),
            ram_used_gib: finite(info.machine?.ram?.used_gib) };
        }
      } catch { /* Missing telemetry does not invalidate an actual answer. */ }
      return { text: answer, ...(reasoning ? { reasoning } : {}),
        ...(finishReason ? { finish_reason: finishReason } : {}), ...(usage ? { usage } : {}),
        ...(timings ? { timings } : {}),
        ...(observation ? { runtime_observation: observation } : {}) };
    },
    async stop(handle) {
      // The upstream runtime checks both identifiers; an unrelated process
      // will not be terminated even if it now owns the same named profile.
      const result = await command(handle.context, ["runtime", "stop", "--profile", PROFILE,
        "--if-owner-id", handle.ownerId, "--if-instance-id", handle.instanceId,
        "--wait", "120", "--output", "json"], 150000);
      if (result.state !== "stopped") fail("sc117_lifecycle_stop_unconfirmed");
      return { state: "stopped" };
    },
  };
}
