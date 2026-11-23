import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSc117ManualLifecycle } from "./sc117-lifecycle.mjs";
import { startMobileChatOrigin } from "./mobile-chat-origin.mjs";

const key = Buffer.alloc(32, 11).toString("base64url");
const encode = text => Buffer.from(text).toString("base64url");
function sign(method, path, body = "", nonce = encode("abcdefghijklmnop")) {
  const time = String(Math.floor(Date.now() / 1000));
  const digest = createHash("sha256").update(body).digest("base64url");
  const value = ["QWEN-MOBILE-V1", time, nonce, method, path, digest].join("\n");
  return {
    "x-qwen-mobile-time": time,
    "x-qwen-mobile-nonce": nonce,
    "x-qwen-mobile-signature": createHmac("sha256", Buffer.from(key, "base64url")).update(value).digest("base64url")
  };
}

test("HTTP generation survives client disconnect, persists partial output, stops manually and reopens", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-mobile-http-"));
  let calls = 0, started;
  const firstDelta = new Promise(resolve => { started = resolve; });
  const lifecycle = createSc117ManualLifecycle({ engine: {
    start: async () => ({ ownerId: "a".repeat(32), instanceId: "b".repeat(32) }),
    verify: async () => {}, stop: async () => ({ state: "stopped" }),
    generate: async (_handle, _prompt, messages, { parameters, onDelta, signal }) => {
      calls++;
      assert.equal(messages[0].content, "  " + "original ".repeat(20000));
      assert.deepEqual(parameters, { temperature: 0.7, max_tokens: -1 });
      await onDelta({ text: "  exact 🙂\n<script>inert</script>  ", reasoning: "original reasoning" });
      started();
      await new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
  } });
  const options = { lifecycle, sharedKey: key, storeFile: path.join(dir, "history.sqlite"), port: 0 };
  let origin = await startMobileChatOrigin(options);
  t.after(async () => {
    if (lifecycle.canUnload()) await lifecycle.unload({ ownerApproved: true });
    await origin.close();
    await rm(dir, { recursive: true, force: true });
  });
  const request = async (route, value, post = value !== undefined) => {
    const body = value === undefined ? "" : JSON.stringify(value), method = post ? "POST" : "GET";
    const response = await fetch(origin.url + route, { method,
      headers: { ...sign(method, route, body, randomBytes(16).toString("base64url")), "content-type": "application/json" },
      body: body || undefined });
    return { status: response.status, body: await response.json() };
  };
  const input = { revision: 0, activeId: "chat", items: [{ id: "chat", title: "original", messages: [
    { role: "user", content: "  " + "original ".repeat(20000) }
  ] }] };
  assert.equal((await request("/api/history", input)).status, 200);
  assert.equal((await request("/api/history", input)).status, 409, "stale clients cannot overwrite history");
  await request("/api/load", undefined, true);
  const payload = { conversationId: "chat", requestId: randomUUID(), parameters: { temperature: 0.7, max_tokens: -1 } };
  const accepted = await request("/api/generation", payload);
  assert.equal(accepted.status, 202);
  await firstDelta;
  assert.equal((await request("/api/generation", payload)).body.id, accepted.body.id);
  const progress = (await request("/api/generation")).body.generation;
  assert.equal(progress.text, "  exact 🙂\n<script>inert</script>  ");
  assert.equal(progress.state, "running");
  const stream = await fetch(origin.url + "/api/events", {
    headers: sign("GET", "/api/events", "", randomBytes(16).toString("base64url"))
  });
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  const reader = stream.body.getReader();
  const frame = new TextDecoder().decode((await reader.read()).value);
  const update = JSON.parse(frame.split("\n").find(x => x.startsWith("data: ")).slice(6));
  assert.equal(update.textDelta, progress.text);
  assert.equal(update.replace, true);
  await reader.cancel();
  assert.equal(lifecycle.status().state, "busy", "SSE disconnect does not cancel compute");
  await request("/api/stop", undefined, true);
  for (let i = 0; i < 100 && lifecycle.status().state === "busy"; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await request("/api/generation")).body.generation.state, "stopped");
  const saved = (await request("/api/history")).body;
  assert.equal(saved.items[0].messages.at(-1).content, progress.text);
  assert.equal(saved.items[0].messages.at(-1).reasoning, "original reasoning");
  assert.equal(calls, 1);
  await request("/api/unload", undefined, true);
  assert.equal(await origin.close(), true);
  origin = await startMobileChatOrigin(options);
  assert.deepEqual((await request("/api/history")).body, saved);
  assert.equal((await request("/api/generation", payload)).body.id, accepted.body.id);
  assert.equal(calls, 1, "retry after process restart never duplicates generation");
});
test("mobile origin denies unsigned/replayed/malformed calls; never autoloads", async t => {
  const calls = [];
  let state = "unloaded";
  const lifecycle = {
    status: () => ({ state }),
    canUnload: () => state !== "unloaded",
    async load(owner) { assert.deepEqual(owner, { ownerApproved: true }); calls.push("load"); state = "loaded"; return { state }; },
    async unload(owner) { assert.deepEqual(owner, { ownerApproved: true }); calls.push("unload"); state = "unloaded"; return { state }; },
    async generate({ messages }) { calls.push("generate"); assert.equal(messages[0].content, "Привет"); return { text: "Ответ" }; }
  };
  const origin = await startMobileChatOrigin({ lifecycle, sharedKey: key, port: 0 });
  t.after(async () => { if (state !== "unloaded") await lifecycle.unload({ ownerApproved: true }); await origin.close(); });
  const path = "/api/status";
  const raw = await fetch(origin.url + path);
  assert.equal(raw.status, 403);
  assert.deepEqual(calls, []);
  const auth = sign("GET", path);
  const first = await fetch(origin.url + path, { headers: auth });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).state, "unloaded");
  assert.equal((await fetch(origin.url + path, { headers: auth })).status, 403, "nonce replay denied");
  const forged = sign("GET", path, "", encode("ponmlkjihgfedcba"));
  forged["x-qwen-mobile-signature"] = "b".repeat(43);
  assert.equal((await fetch(origin.url + path, { headers: forged })).status, 403);
  assert.equal((await fetch(origin.url + "/api/load", {
    method: "POST", headers: { ...sign("GET", "/api/load", "", encode("1122334455667788")) }
  })).status, 403, "method must be signed");
  assert.equal((await fetch(origin.url + "/api/load", {
    method: "POST", headers: { ...sign("POST", "/api/load", "", encode("2233445566778899")), origin: "https://evil.example" }
  })).status, 403, "direct browser origin never accepted");
  const asset = await fetch(origin.url + "/chat.js", {
    headers: sign("GET", "/chat.js", "", encode("3344556677889900"))
  });
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /accessMode/);
  assert.deepEqual(calls, []);
  const load = await fetch(origin.url + "/api/load", {
    method: "POST", headers: sign("POST", "/api/load", "", encode("4455667788990011"))
  });
  assert.equal((await load.json()).state, "loaded");
  const body = JSON.stringify({ messages: [{ role: "user", content: "Привет" }] });
  const reply = await fetch(origin.url + "/api/generate", {
    method: "POST", headers: {
      ...sign("POST", "/api/generate", body, encode("5566778899001122")),
      "content-type": "application/json"
    }, body
  });
  assert.deepEqual(await reply.json(), { text: "Ответ" });
  const badBody = await fetch(origin.url + "/api/generate", {
    method: "POST", headers: {
      ...sign("POST", "/api/generate", "{}", encode("6677889900112233")), "content-type": "application/json"
    }, body: "{}"
  });
  assert.equal(badBody.status, 400);
  assert.equal((await (await fetch(origin.url + "/api/unload", {
    method: "POST", headers: sign("POST", "/api/unload", "", encode("7788990011223344"))
  })).json()).state, "unloaded");
  assert.deepEqual(calls, ["load", "generate", "unload"]);
});
test("mobile origin rejects invalid provisioned keys without starting a listener", async () => {
  await assert.rejects(startMobileChatOrigin({ lifecycle: {
    status() {}, load() {}, unload() {}, canUnload() {}, generate() {}
  }, sharedKey: "invalid", port: 0 }), /mobile_origin_key_invalid/);
});
