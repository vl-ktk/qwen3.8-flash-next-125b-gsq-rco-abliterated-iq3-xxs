import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { handleMobileRequest } from "./mobile-chat-worker.mjs";
import { startMobileChatOrigin } from "../windows/mobile-chat-origin.mjs";

const b64 = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

test("Access-signed Worker -> HMAC -> real loopback HTTP -> manual lifecycle, no autoload", async t => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "offline-integration-key", alg: "RS256" };
  const domain = "https://offline-integration.cloudflareaccess.com";
  const aud = "offlineIntegrationAudience123456";
  const now = Math.floor(Date.now() / 1000);
  const jwtBody = { iss: domain, aud: [aud], iat: now, exp: now + 600, email: "owner@example.test" };
  const unsigned = b64({ alg: "RS256", kid: jwk.kid }) + "." + b64(jwtBody);
  const jwt = unsigned + "." + sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
  const key = Buffer.alloc(32, 23).toString("base64url");
  const called = [];
  let state = "unloaded";
  const lifecycle = {
    status: () => ({ state }),
    canUnload: () => state === "loaded",
    load: async () => { called.push("load"); state = "loaded"; return { state }; },
    unload: async () => { called.push("unload"); state = "unloaded"; return { state }; },
    generate: async ({ messages }) => {
      called.push("generate");
      assert.equal(messages.at(-1).content, "Тест связи");
      return { text: "Связь работает" };
    }
  };
  const origin = await startMobileChatOrigin({ lifecycle, sharedKey: key, port: 0 });
  t.after(async () => {
    if (state !== "unloaded") await lifecycle.unload();
    await origin.close();
  });
  const env = {
    QWEN_MOBILE_TEAM_DOMAIN: domain, QWEN_MOBILE_AUD: aud,
    QWEN_MOBILE_OWNER_EMAIL: "owner@example.test", QWEN_MOBILE_SHARED_KEY: key,
    QWEN_MOBILE_ORIGIN: {
      fetch: async req => fetch(origin.url + new URL(req.url).pathname, {
        method: req.method,
        headers: req.headers,
        body: req.method === "POST" ? await req.text() : undefined
      })
    }
  };
  const keyFetch = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
  const api = async (path, body = undefined) => {
    const method = body === undefined ? "GET" : "POST";
    const headers = { "cf-access-jwt-assertion": jwt,
      ...(method === "POST" ? { origin: "https://iphone.example" } : {}),
      ...(typeof body === "string" && body ? { "content-type": "application/json" } : {}) };
    return handleMobileRequest(new Request("https://iphone.example" + path, {
      method, headers, body: body || undefined
    }), env, keyFetch);
  };
  const asset = await api("/");
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /qwen-remote-mode/);
  assert.equal(called.length, 0, "visiting iPhone panel must not start GPU");
  const initial = await api("/api/status");
  assert.equal((await initial.json()).state, "unloaded");
  assert.equal(called.length, 0);
  const post = async path => handleMobileRequest(new Request("https://iphone.example" + path, {
    method: "POST", headers: { "cf-access-jwt-assertion": jwt, origin: "https://iphone.example" }
  }), env, keyFetch);
  const loaded = await post("/api/load");
  assert.equal((await loaded.json()).state, "loaded");
  const body = JSON.stringify({ messages: [{ role: "user", content: "Тест связи" }] });
  const response = await handleMobileRequest(new Request("https://iphone.example/api/generate", {
    method: "POST", headers: {
      "cf-access-jwt-assertion": jwt, origin: "https://iphone.example", "content-type": "application/json"
    }, body
  }), env, keyFetch);
  assert.deepEqual(await response.json(), { text: "Связь работает" });
  const unloaded = await post("/api/unload");
  assert.equal((await unloaded.json()).state, "unloaded");
  assert.deepEqual(called, ["load", "generate", "unload"]);
});
