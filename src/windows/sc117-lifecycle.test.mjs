import test from "node:test";
import assert from "node:assert/strict";
import { createSc117ManualLifecycle, createSc117StrataEngine, prepareSc117RuntimeProfile } from "./sc117-lifecycle.mjs";

const owned = { ownerId: "a".repeat(32), instanceId: "b".repeat(32) };
test("Strata SSE preserves split Unicode, parameters, reasoning and exact final text", async () => {
  const expected = "  Ответ 🙂\n<script>literal</script>  ";
  const wire = new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: "мысль" } }] }) + '\n\n' +
    'data: ' + JSON.stringify({ choices: [{ delta: { content: expected } }] }) + '\n\n' +
    'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { completion_tokens: 7 } }) + '\n\ndata: [DONE]\n\n');
  let sent;
  const engine = createSc117StrataEngine({ fetchImpl: async (url, options) => {
    if (url.endsWith("/v1/status")) return new Response("{}");
    sent = JSON.parse(options.body);
    return new Response(new ReadableStream({ start(controller) {
      for (let i = 0; i < wire.length; i++) controller.enqueue(wire.slice(i, i + 1));
      controller.close();
    } }));
  } });
  const deltas = [], parameters = { temperature: 0.8, top_p: 0.93, top_k: 64, min_p: 0.02, repeat_penalty: 1.1, seed: 42, max_tokens: -1 };
  const messages = [{ role: "user", content: "  original  " }];
  const result = await engine.generate({ context: { env: { STRATA_API_KEY: "secret" } } }, "", messages,
    { parameters, onDelta: delta => deltas.push(delta) });
  assert.deepEqual(sent, { model: "ktk-sc117-iq3xxs", messages, ...parameters, stream: true });
  assert.equal(result.text, expected);
  assert.equal(deltas.map(x => x.text).join(""), expected);
  assert.equal(result.reasoning, "мысль");
  assert.equal(result.finish_reason, "stop");
  assert.equal(result.usage.completion_tokens, 7);
});
function mockEngine({ verifyFails = false, stopFails = false } = {}) {
  const calls = [];
  const engine = {
    start: async () => { calls.push("start"); return owned; },
    verify: async () => { calls.push("verify"); if (verifyFails) throw Error("verify_failed"); },
    generate: async (_handle, prompt) => { calls.push("generate"); return { text: prompt.toUpperCase() }; },
    stop: async handle => { assert.equal(handle.ownerId, owned.ownerId); calls.push("stop");
      return { state: stopFails ? "failed" : "stopped" }; },
  };
  return { calls, engine };
}

test("real Strata adapter does not truncate thinking or final answers at 256 tokens", async () => {
  const calls = [];
  const engine = createSc117StrataEngine({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => url.endsWith("/v1/status") ? {} :
      { choices: [{ message: { content: "42" } }] } };
  } });
  const result = await engine.generate({ context: { env: { STRATA_API_KEY: "test" } } }, "", [{ role: "user", content: "19+23?" }]);
  assert.equal(result.text, "42");
  const request = calls.find(c => c.url.endsWith("/v1/chat/completions"));
  assert.ok(request);
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, "ktk-sc117-iq3xxs");
  assert.equal(body.max_tokens, -1, "explicit engine-supported uncapped mode overrides shared output defaults");
  assert.deepEqual(body.messages, [{ role: "user", content: "19+23?" }]);
  assert.equal(request.options.signal, undefined, "generation has no application timer");
});

test("manual controller is unloaded and has no background start on status or request", async () => {
  const { engine, calls } = mockEngine(), control = createSc117ManualLifecycle({ engine });
  assert.deepEqual(control.status(), { state: "unloaded", model_loaded: false, active_requests: 0 });
  await assert.rejects(control.generate({ prompt: "hello" }), /model_not_loaded/);
  await assert.rejects(control.load(), /owner_approval_required/);
  await assert.rejects(control.unload(), /owner_approval_required/);
  assert.deepEqual(calls, []);
});

test("explicit load, bounded generation, and explicit owned unload", async () => {
  const { engine, calls } = mockEngine(), control = createSc117ManualLifecycle({ engine });
  assert.equal((await control.load({ ownerApproved: true })).state, "loaded");
  assert.equal(control.status().model_loaded, true);
  assert.deepEqual(await control.generate({ prompt: "ready" }), { text: "READY" });
  assert.equal(control.status().state, "loaded");
  assert.equal((await control.unload({ ownerApproved: true })).state, "unloaded");
  assert.deepEqual(calls, ["start", "verify", "generate", "stop"]);
  assert.equal(control.status().model_loaded, false);
  await assert.rejects(control.generate({ prompt: "no auto-load" }), /model_not_loaded/);
  await assert.rejects(control.generate({ prompt: "a".repeat(16385) }), /model_not_loaded/);
  assert.deepEqual(calls, ["start", "verify", "generate", "stop"]);
});

test("local conversation accepts larger prompts and dozens of turns without silently truncating", async () => {
  const { engine } = mockEngine();
  let observed = null;
  engine.generate = async (_handle, _prompt, messages) => { observed = messages; return { text: "ok" }; };
  const controller = createSc117ManualLifecycle({ engine });
  await controller.load({ ownerApproved: true });
  const messages = Array.from({ length: 2001 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: "x".repeat(1000) }));
  assert.equal((await controller.generate({ messages })).text, "ok");
  assert.equal(observed.length, 2001);
  assert.equal((await controller.generate({ messages: [...messages, { role: "assistant", content: "extra" }, { role: "user", content: " "+"x".repeat(200000)+" " }] })).text, "ok");
  assert.equal(observed.at(-1).content.length, 200002);
  await controller.unload({ ownerApproved: true });
});

test("unload drains an active request, rejects new requests, then exact-stops", async () => {
  let finish;
  const { engine, calls } = mockEngine();
  engine.generate = async () => { calls.push("generate"); return new Promise(resolve => { finish = resolve; }); };
  const control = createSc117ManualLifecycle({ engine });
  await control.load({ ownerApproved: true });
  const inFlight = control.generate({ prompt: "long generation" });
  assert.equal(control.status().state, "busy");
  const draining = control.unload({ ownerApproved: true });
  assert.equal(control.status().state, "draining");
  assert.equal(control.status().active_requests, 1);
  await assert.rejects(control.generate({ prompt: "second" }), /generation_unavailable/);
  assert.equal(calls.includes("stop"), false);
  finish({ text: "finished" });
  assert.deepEqual(await inFlight, { text: "finished" });
  assert.equal((await draining).state, "unloaded");
  assert.equal(calls.at(-1), "stop");
});

test("failed verify cleans up the exact runtime, does not claim success", async () => {
  const { engine, calls } = mockEngine({ verifyFails: true });
  const control = createSc117ManualLifecycle({ engine });
  await assert.rejects(control.load({ ownerApproved: true }), /verify_failed/);
  assert.deepEqual(calls, ["start", "verify", "stop"]);
  assert.equal(control.status().state, "unloaded");
});

test("failed stop blocks any new load and preserves uncertain runtime", async () => {
  const { engine, calls } = mockEngine({ stopFails: true });
  const control = createSc117ManualLifecycle({ engine });
  await control.load({ ownerApproved: true });
  await assert.rejects(control.unload({ ownerApproved: true }), /manual_attention_required/);
  assert.equal(control.status().state, "error");
  assert.equal(control.status().model_loaded, "unknown");
  await assert.rejects(control.load({ ownerApproved: true }), /load_not_allowed/);
  assert.deepEqual(calls, ["start", "verify", "stop"]);
});

test("failed verification plus unconfirmed cleanup never claims unloaded", async () => {
  const { engine } = mockEngine({ verifyFails: true, stopFails: true });
  const control = createSc117ManualLifecycle({ engine });
  await assert.rejects(control.load({ ownerApproved: true }), /cleanup_unconfirmed_manual_attention_required/);
  assert.equal(control.status().model_loaded, "unknown");
});

test("invalid ownership and noninteractive Windows cannot start an engine", async () => {
  const invalid = createSc117ManualLifecycle({ engine: { ...mockEngine().engine,
    start: async () => ({ ownerId: "invalid", instanceId: "b".repeat(32) }) } });
  await assert.rejects(invalid.load({ ownerApproved: true }), /start_unconfirmed_manual_attention_required/);
  assert.equal(invalid.status().state, "error");

  const adapter = createSc117StrataEngine({ platform: "linux", arch: "x64", localAppData: "/tmp/test",
    resolveModelRoot: async () => { throw Error("must not read model"); },
    invokeCommand: async () => { throw Error("must not run"); } });
  await assert.rejects(adapter.start(), /interactive_windows_user_required/);
});

import { strataCommand } from "./sc117-inference.mjs";

test("recover only the pinned lost-owner runtime before changing its profile", async () => {
  const profile = "ktk-sc117-iq3xxs", configFile = "C:/KTK/run-config.json";
  for (const scenario of ["stale", "active", "foreign", "uncertain", "other_error", "still_stale", "cleanup_failed", "stopped"]) {
    const calls = [];
    const stale = { schema_version: 1, ok: false, profile, state: "stale", error: "owner_host_lost", exit_code: 6 };
    const command = (args, timeout, allowStaleStatus = false) => strataCommand({
      python: "python", entry: "strata", cwd: ".", env: {}, args, timeout, allowStaleStatus,
      invoke: async (_python, argv) => {
        const op = argv.slice(1, 3).join(" ");
        calls.push(op);
        if (op === "runtime status") {
          assert.deepEqual(argv.slice(3), ["--profile", profile, "--output", "json"]);
          if (scenario === "active") return { stdout: JSON.stringify({ schema_version: 1, ok: true, profile, state: "ready" }) };
          if (scenario === "stopped" || (calls.includes("runtime cleanup") && scenario !== "still_stale"))
            return { stdout: JSON.stringify({ schema_version: 1, ok: true, profile, state: "stopped" }) };
          const doc = scenario === "uncertain" ? { ...stale, error: "other" } : stale;
          throw Object.assign(new Error("private CLI error"), { code: scenario === "other_error" ? 7 : 6, stdout: JSON.stringify(doc) });
        }
        if (op === "profile list") return { stdout: JSON.stringify({ schema_version: 1, ok: true, profiles: [{ id: profile }] }) };
        if (op === "profile show") return { stdout: JSON.stringify({ schema_version: 1, ok: true, profile: { id: profile, source_config: scenario === "foreign" ? "foreign.json" : configFile } }) };
        if (op === "runtime cleanup") {
          assert.deepEqual(argv.slice(3), ["--profile", profile, "--output", "json"]);
          if (scenario === "cleanup_failed") throw Object.assign(new Error("failed"), { code: 6 });
          return { stdout: JSON.stringify({ schema_version: 1, ok: true, state: "cleaned", ended: [], stuck: [], unverifiable: [], recovered: true, exit_code: 0 }) };
        }
        throw Error("unexpected command");
      }
    });
    if (scenario === "stale" || scenario === "stopped") {
      const result = await prepareSc117RuntimeProfile(command, configFile);
      assert.equal(result.profiles[0].id, profile);
      assert.deepEqual(calls, scenario === "stale" ? ["runtime status", "profile list", "profile show", "runtime cleanup", "runtime status"] : ["runtime status", "profile list", "profile show"]);
    } else {
      await assert.rejects(prepareSc117RuntimeProfile(command, configFile), /sc117_/);
      assert.equal(calls.includes("runtime cleanup"), ["still_stale", "cleanup_failed"].includes(scenario), scenario);
    }
  }
});
