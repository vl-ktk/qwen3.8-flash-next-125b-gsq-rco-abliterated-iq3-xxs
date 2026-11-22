import { createSc117ManualLifecycle, createSc117StrataEngine } from "./sc117-lifecycle.mjs";
import { testSc117Inference } from "./sc117-inference.mjs";
import { startLocalChat } from "./local-chat.mjs";
import { lstat } from "node:fs/promises";
import { findSc117ReadyRoot, validateSc117InferenceReady, strataCommand, sc117PythonEnvironment } from "./sc117-inference.mjs";
import { strataInstallRoot, verifyStrataEngineInventory } from "./strata-installer.mjs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { hashSc117File, sc117AssetLocation } from "./sc117-model.mjs";
import lock from "./sc117-model.lock.json" with { type: "json" };

const fail = code => { throw Object.assign(new Error(code), { code }); };

export async function verifyAcceptanceFiles() {
  const modelRoot = await findSc117ReadyRoot();
  const prepared = await validateSc117InferenceReady({ modelRoot, strataRoot: strataInstallRoot() });
  const inventory = await strataCommand({ ...prepared, cwd: path.dirname(prepared.entry),
    env: sc117PythonEnvironment(prepared.strataRoot, randomBytes(32).toString("hex")),
    args: ["components", "engines", "--output", "json"] });
  const engine = verifyStrataEngineInventory(JSON.stringify(inventory));
  for (const asset of lock.files) {
    const file = sc117AssetLocation(modelRoot, asset);
    const meta = await lstat(file);
    if (!meta.isFile() || meta.isSymbolicLink() || meta.size !== asset.bytes ||
        await hashSc117File(file) !== asset.sha256) fail("acceptance_model_hash_mismatch");
  }
  return { files: lock.files.length, engine };
}

// Called only by a separate, explicitly owner-approved acceptance task.
// Normal repair, startup, status and chat construction never invoke this.
export async function runSc117ManualAcceptance({ approved = false,
  firstInference = testSc117Inference, engine = null, openPanel = startLocalChat,
  verifyFiles = verifyAcceptanceFiles, fetchImpl = fetch, onStage = null } = {}) {
  if (approved !== true) fail("acceptance_owner_approval_required");
  if (onStage) await onStage("rehashing_six_pinned_assets");
  const verified = await verifyFiles();
  if (verified?.files !== 6) fail("acceptance_model_hashes_unverified");
  if (verified.engine?.backend !== "cuda" || verified.engine.version !== "0.1.63" ||
      !["cuda12", "cuda13"].includes(verified.engine.variant)) fail("acceptance_cuda_engine_unverified");
  const lifecycle = createSc117ManualLifecycle({ engine: engine ?? createSc117StrataEngine() });
  // Reserve the normal panel port BEFORE any GPU work. An existing owner
  // panel blocks acceptance rather than competing for its model profile.
  const panel = await openPanel({ lifecycle });
  const url = new URL(panel.url);
  if (url.hostname !== "127.0.0.1" || url.protocol !== "http:" || !url.hash) fail("acceptance_panel_untrusted");
  const origin = url.origin;
  const authorization = "Bearer " + url.hash.slice(1);
  const request = async (action, body) => {
    const response = await fetchImpl(origin + "/api/" + action, {
      method: "POST", redirect: "error",
      headers: { authorization, origin, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(25 * 60 * 1000),
    });
    if (!response.ok) fail("acceptance_panel_request_failed");
    return response.json();
  };
  const cycles = [];
  let failure;
  try {
    if (lifecycle.status().state !== "unloaded") fail("acceptance_panel_autoloaded");
    if (onStage) await onStage("initial_cuda_test");
    const first = await firstInference({ approved: true });
    if (first?.status !== "inference_verified_and_stopped" || first.inference_tested !== true || !first.response_received) {
      fail("acceptance_initial_inference_unverified");
    }
    for (let cycle = 1; cycle <= 2; cycle++) {
      if (onStage) await onStage("manual_load_" + cycle);
      if ((await request("load")).state !== "loaded") fail("acceptance_manual_load_unverified");
      if (onStage) await onStage("manual_generate_" + cycle);
      const result = await request("generate", { messages: [{ role: "user",
        content: cycle === 1 ? "Сколько будет 19 плюс 23? Ответь коротко." : "Назови столицу Франции. Ответь одним словом." }] });
      if (typeof result.text !== "string" || !result.text.trim()) fail("acceptance_manual_response_empty");
      if (onStage) await onStage("manual_unload_" + cycle);
      if ((await request("unload")).state !== "unloaded") fail("acceptance_manual_unload_unverified");
      cycles.push({ cycle, response: result.text.trim().slice(0, 512), runtime_state: "stopped",
        ...(result.runtime_observation ? { runtime_observation: result.runtime_observation } : {}) });
    }
  } catch (error) { failure = error; }
  finally {
    if (lifecycle.canUnload()) {
      try { await lifecycle.unload({ ownerApproved: true }); }
      catch { failure = Object.assign(new Error("acceptance_cleanup_unconfirmed_manual_attention"), { code: "acceptance_cleanup_unconfirmed_manual_attention" }); }
    }
    if (!await panel.close()) failure = Object.assign(new Error("acceptance_runtime_state_unknown_manual_attention"), { code: "acceptance_runtime_state_unknown_manual_attention" });
  }
  if (failure) throw failure;
  return { status: "passed", inference_verified: true, backend: "cuda", runtime_state: "stopped",
    assets_sha256_verified: 6, cuda_engine: { version: verified.engine.version, variant: verified.engine.variant }, manual_cycles: cycles,
    note: "Real local panel HTTP actions; browser rendering is tested separately." };
}
