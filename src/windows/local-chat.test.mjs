import assert from "node:assert/strict";
import test from "node:test";
import { Script } from "node:vm";
import { startLocalChat } from "./local-chat.mjs";
import { createSc117ManualLifecycle } from "./sc117-lifecycle.mjs";

test("loopback owner chat loads, answers with context, drains, and reloads only on explicit requests", async t => {
  const calls = [];
  const owner = { ownerId: "1".repeat(32), instanceId: "2".repeat(32) };
  let reply;
  let started;
  const startedGenerating = new Promise(resolve => { started = resolve; });
  const engine = {
    start: async () => { calls.push("start"); return owner; },
    verify: async () => { calls.push("verify"); },
    generate: async (handle, prompt, messages) => {
      assert.equal(handle, owner);
      assert.equal(prompt, "What was my name?");
      assert.deepEqual(messages, [
        { role: "user", content: "My name is ALEX" },
        { role: "assistant", content: "Hello" },
        { role: "user", content: prompt },
      ]);
      calls.push("generate");
      return new Promise(resolve => { reply = resolve; started(); });
    },
    stop: async handle => { assert.equal(handle, owner); calls.push("stop"); return { state: "stopped" }; },
  };
  const lifecycle = createSc117ManualLifecycle({ engine });
  const panel = await startLocalChat({ lifecycle, port: 0 });
  t.after(async () => {
    reply?.({ text: "ALEX" });
    if (lifecycle.canUnload()) await lifecycle.unload({ ownerApproved: true });
    await panel.close();
  });
  const location = new URL(panel.url);
  const origin = location.origin;
  const authorization = "Bearer " + location.hash.slice(1);
  const request = (action, { method = "GET", body, headers = {} } = {}) => fetch(origin + "/api/" + action, {
    method,
    headers: { authorization, ...(method === "POST" ? { origin, "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const state = async () => (await (await request("status")).json()).state;
  const page = await fetch(origin);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const html = await page.text();
  assert.match(html, /Загрузить/);
  assert.match(html, /maxlength="16384"/);
  const client = await fetch(origin + "/chat.js");
  const script = await client.text();
  assert.doesNotThrow(() => new Script(script));
  assert.match(script, /target\.messages\.slice\(-40\)/);
  assert.ok(script.includes("while (keep.length && keep.reduce((size, item) => size + item.content.length, text.length) > 80000)"));
  assert.ok(script.includes("target.messages.push(user, { role: \"assistant\", content: reply.text });"));
  assert.match(script, /localStorage\.setItem\(storageKey/);
  assert.match(script, /sessionStorage\.setItem\("ktk-chat-session", token\)/);
  assert.doesNotMatch(script, /localStorage\.setItem\([^\n]*token/);
  assert.match(script, /bubble\.textContent = content/);
  assert.match(html, /id="conversations"/);
  assert.match(html, /id="settings"/);
  assert.match(html, /name="viewport"/);
  const manifestResponse = await fetch(origin + "/manifest.webmanifest");
  assert.equal(manifestResponse.status, 200);
  assert.match(manifestResponse.headers.get("content-type"), /application\/manifest\+json/);
  assert.deepEqual(JSON.parse(await manifestResponse.text()).display, "standalone");
  const iconResponse = await fetch(origin + "/icon.svg");
  assert.equal(iconResponse.status, 200);
  assert.match(iconResponse.headers.get("content-type"), /image\/svg\+xml/);
  assert.match(await iconResponse.text(), /<svg/);
  assert.match(page.headers.get("content-security-policy"), /manifest-src 'self'/);
  assert.match(page.headers.get("content-security-policy"), /img-src 'self'/);

  assert.equal(await state(), "unloaded");
  assert.equal((await request("status", { headers: { authorization: "" } })).status, 403);
  assert.equal((await request("load", { method: "POST", headers: { origin: "http://other.example" } })).status, 403);
  assert.equal((await request("load", { method: "POST", headers: { origin: "" } })).status, 403);
  assert.equal((await request("load")).status, 404);
  const body = {
    messages: [
      { role: "user", content: "My name is ALEX" },
      { role: "assistant", content: "Hello" },
      { role: "user", content: "What was my name?" },
    ],
  };
  const generate = () => request("generate", { method: "POST", body });
  assert.deepEqual(await (await generate()).json(), { error: "model_not_loaded" });
  assert.deepEqual(calls, []);
  assert.equal((await request("load", { method: "POST" })).status, 200);
  assert.equal(await panel.close(), false);
  const response = generate();
  await startedGenerating;
  assert.equal(await state(), "busy");
  const unload = request("unload", { method: "POST" });
  for (let attempt = 0; attempt < 10 && await state() !== "draining"; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(await state(), "draining");
  assert.equal((await generate()).status, 409);
  assert.deepEqual(calls, ["start", "verify", "generate"]);
  reply({ text: "ALEX" });
  assert.deepEqual(await (await response).json(), { text: "ALEX" });
  assert.equal((await (await unload).json()).state, "unloaded");
  assert.equal((await request("load", { method: "POST" })).status, 200);
  assert.equal((await request("unload", { method: "POST" })).status, 200);
  assert.deepEqual(calls, ["start", "verify", "generate", "stop", "start", "verify", "stop"]);
});
