import test from "node:test";
import assert from "node:assert/strict";
import { runSc117ManualAcceptance } from "./sc117-acceptance.mjs";
import { startLocalChat } from "./local-chat.mjs";

const initial = async () => ({ status: "inference_verified_and_stopped", inference_tested: true, response_received: true });
const files = async () => ({ files: 6, engine: { backend: "cuda", version: "0.1.63", variant: "cuda13" } });
const panel = options => startLocalChat({ ...options, port: 0 });
function fixture(failStop = false) {
  const calls = [];
  const engine = {
    start: async () => { calls.push("start"); return { ownerId: "a".repeat(32), instanceId: "b".repeat(32) }; },
    verify: async () => { calls.push("verify"); },
    generate: async (_owner, text) => { calls.push("generate"); return { text: text.includes("19") ? "42" : "Париж" }; },
    stop: async () => { calls.push("stop"); if (failStop) throw Error("private exception"); return { state: "stopped" }; },
  };
  return { calls, engine };
}

test("explicit acceptance exercises the real local HTTP load/generate/unload handlers twice", async () => {
  const f = fixture();
  const result = await runSc117ManualAcceptance({ approved: true, verifyFiles: files, firstInference: initial, engine: f.engine, openPanel: panel });
  assert.equal(result.status, "passed");
  assert.equal(result.runtime_state, "stopped");
  assert.equal(result.assets_sha256_verified, 6);
  assert.deepEqual(result.manual_cycles.map(c => c.response), ["42", "Париж"]);
  assert.deepEqual(f.calls, ["start", "verify", "generate", "stop", "start", "verify", "generate", "stop"]);
});

test("approval and all hashes are required before the first CUDA start", async () => {
  let calls = 0;
  const firstInference = async () => { calls++; return initial(); };
  await assert.rejects(runSc117ManualAcceptance({ firstInference }), /owner_approval_required/);
  await assert.rejects(runSc117ManualAcceptance({ approved: true, firstInference, verifyFiles: async () => ({ files: 5 }) }), /hashes_unverified/);
  assert.equal(calls, 0);
  await assert.rejects(runSc117ManualAcceptance({ approved: true, firstInference, verifyFiles: async () => ({ files: 6, engine: { backend: "cpu" } }) }), /cuda_engine_unverified/);
  assert.equal(calls, 0);
  await assert.rejects(runSc117ManualAcceptance({ approved: true, verifyFiles: files, openPanel: panel, firstInference: async () => ({ status: "queued" }) }), /initial_inference_unverified/);
});

test("an already-open local panel blocks acceptance before any GPU load", async () => {
  let calls = 0;
  await assert.rejects(runSc117ManualAcceptance({ approved: true, verifyFiles: files,
    firstInference: async () => { calls++; return initial(); },
    openPanel: async () => { throw Object.assign(Error("port occupied"), { code: "EADDRINUSE" }); } }), /port occupied/);
  assert.equal(calls, 0);
});

test("generation failure stops the exact owned runtime and never reports passed", async () => {
  const f = fixture();
  f.engine.generate = async () => { throw Object.assign(Error("private"), { code: "sc117_generation_failed" }); };
  await assert.rejects(runSc117ManualAcceptance({ approved: true, verifyFiles: files, firstInference: initial, engine: f.engine, openPanel: panel }), /panel_request_failed/);
  assert.deepEqual(f.calls, ["start", "verify", "stop"]);
});
