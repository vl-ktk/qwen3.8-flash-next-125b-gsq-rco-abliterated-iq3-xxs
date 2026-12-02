import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { sc117MobileServeConfig, sc117ServeConfig, saveSc117OwnedConfig } from "./sc117-inference.mjs";
import { createSc117StrataEngine } from "./sc117-lifecycle.mjs";

test("mobile freedom config uses trained context and disables answer rewriting/stopping heuristics", () => {
  const root = path.resolve("fixture"), expert = path.resolve("expert-profile.bin");
  const config = sc117MobileServeConfig(root, 64 * 2 ** 30, expert);
  const arg = key => config.args[config.args.indexOf(key) + 1];
  assert.equal(arg("--max-context"), "262144");
  assert.equal(arg("--kv"), "int8");
  assert.equal(arg("--kv-resident"), "32768");
  assert.ok(!config.args.includes("--kv-streaming"));
  for (const key of ["answer_room", "reasoning_close_retry", "reasoning_loop_recovery", "tool_call_recovery", "fit_max_tokens"]) assert.equal(config[key], false);
  assert.equal(config.repeat_stop_tokens, 0);
  assert.equal(config.reasoning_budget_tokens, 0);
  assert.equal(Object.hasOwn(config, "max_tokens"), false);
  assert.equal(Object.hasOwn(config, "system_prompt"), false);
  const custom = sc117MobileServeConfig(root, 64 * 2 ** 30, expert, { context_tokens: 131072, kv: "k8v4", resident_gib: 39 });
  assert.equal(custom.args[custom.args.indexOf("--max-context") + 1], "131072");
  assert.throws(() => sc117MobileServeConfig(root, 64 * 2 ** 30, expert, { context_tokens: 262145 }), /options_invalid/);
  assert.throws(() => sc117MobileServeConfig(root, 64 * 2 ** 30, expert, { exe: "untrusted" }), /options_invalid/);
});

test("mobile KV mode matches Strata setup without forwarding the setup-only flag", () => {
  const root = path.resolve("fixture"), expert = path.resolve("expert-profile.bin");
  for (const [ram, mode, context_tokens, expected] of [
    [64, "on", 65536, true], [64, "on", 32768, false], [64, "off", 262144, false],
    [64, "auto", 262144, true], [48, "auto", 262144, false],
  ]) {
    const { args } = sc117MobileServeConfig(root, ram * 2 ** 30, expert, { context_tokens, kv_streaming: mode });
    assert.equal(args.includes("--kv-resident"), expected);
    assert.ok(!args.includes("--kv-streaming"));
  }
});

test("freedom config migration backs up exact recognized template and rejects modified configurations", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ktk-freedom-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "ktk-runtime"), expert = path.join(root, "expert-profile.bin");
  await mkdir(dir);
  const base = sc117ServeConfig(root, 64 * 2 ** 30, expert);
  const freedom = sc117MobileServeConfig(root, 64 * 2 ** 30, expert);
  await saveSc117OwnedConfig(dir, base);
  await assert.rejects(saveSc117OwnedConfig(dir, freedom, { migrateLegacy: true }), /config_modified/);
  await saveSc117OwnedConfig(dir, freedom, { migrateLegacy: true, recognizedPrevious: base });
  const backup = (await readdir(dir)).find(x => /^run-config.pre-[a-f0-9]{64}.json$/.test(x));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, backup), "utf8")), base);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, "run-config.json"), "utf8")), freedom);
  const oldMobile = sc117MobileServeConfig(root, 64 * 2 ** 30, expert, {}, { legacyKvFlag: true });
  assert.deepEqual(oldMobile.args.slice(-2), ["--kv-streaming", "on"]);
  const oldDir = path.join(root, "old-ktk-runtime");
  await saveSc117OwnedConfig(oldDir, oldMobile);
  await saveSc117OwnedConfig(oldDir, freedom, { migrateLegacy: true, recognizedPrevious: oldMobile });
  assert.deepEqual(JSON.parse(await readFile(path.join(oldDir, "run-config.json"), "utf8")), freedom);
});

test("effective inference inspection exposes template and actual context without credentials", async () => {
  const secret = "PRIVATE_API_KEY";
  const engine = createSc117StrataEngine({ freedomProfile: true, fetchImpl: async (url, options) => {
    assert.ok(url.endsWith("/props"));
    assert.equal(options.headers.Authorization, "Bearer " + secret);
    return Response.json({ default_generation_settings: { n_ctx: 262144, params: { n_predict: -1 } },
      chat_template: "original template", api_key: secret, env: { secret }, model_path: "private path" });
  } });
  const result = await engine.describe({ context: { env: { STRATA_API_KEY: secret }, config: {
    args: ["--native", "private-path", "--max-context", "262144"]
  } } });
  assert.equal(result.active_context_tokens, 262144);
  assert.equal(result.hardware_maximum_verified, false);
  assert.equal(result.chat_template, "original template");
  assert.equal(result.shell_system_prompt, null);
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(JSON.stringify(result).includes("private-path"), false);
});
