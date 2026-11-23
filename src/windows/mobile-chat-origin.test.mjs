import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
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
