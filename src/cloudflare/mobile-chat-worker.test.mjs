import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createHmac, createHash, generateKeyPairSync, sign } from "node:crypto";
import worker, { handleMobileRequest } from "./mobile-chat-worker.mjs";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key-1", alg: "RS256" };
const b64 = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const domain = "https://ktk-test.cloudflareaccess.com", audience = "ktkmobiletestapplicationaud123456";
const secret = Buffer.alloc(32, 19).toString("base64url");
function token(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: domain, aud: [audience], email: "owner@example.test",
    iat: now, exp: now + 600, ...overrides };
  const base = b64({ alg: "RS256", typ: "JWT", kid: "test-key-1" }) + "." + b64(payload);
  return base + "." + sign("RSA-SHA256", Buffer.from(base), privateKey).toString("base64url");
}
const keys = async url => {
  assert.equal(url, domain + "/cdn-cgi/access/certs");
  return { ok: true, json: async () => ({ keys: [jwk] }) };
};
function setup() {
  const forwarded = [];
  const env = {
    QWEN_MOBILE_TEAM_DOMAIN: domain, QWEN_MOBILE_AUD: audience,
    QWEN_MOBILE_OWNER_EMAIL: "owner@example.test", QWEN_MOBILE_SHARED_KEY: secret,
    QWEN_MOBILE_ORIGIN: {
      fetch: async request => {
        const body = await request.text();
        forwarded.push({ request, body });
        const headers = request.headers;
        assert.equal(headers.get("authorization"), null);
        assert.equal(headers.get("cookie"), null);
        assert.equal(headers.get("cf-access-jwt-assertion"), null);
        const digest = createHash("sha256").update(body).digest("base64url");
        const data = ["QWEN-MOBILE-V1", headers.get("x-qwen-mobile-time"),
          headers.get("x-qwen-mobile-nonce"), request.method, new URL(request.url).pathname, digest].join("\n");
        const actual = createHmac("sha256", Buffer.from(secret, "base64url")).update(data).digest("base64url");
        assert.equal(headers.get("x-qwen-mobile-signature"), actual);
        return new Response(new URL(request.url).pathname === "/" ?
          "<!doctype html><html><head><title>Qwen</title></head><body>OK</body></html>" :
          JSON.stringify({ state: "loaded", can_unload: true }), { status: 200 });
      }
    }
  };
  const request = (pathname, { method = "GET", assertion = token(), origin = undefined, body = undefined,
    contentType = undefined } = {}) => new Request("https://qwen-mobile.example" + pathname, {
    method, headers: { "cf-access-jwt-assertion": assertion,
      ...(origin === undefined ? {} : { origin }),
      ...(contentType ? { "content-type": contentType } : {}) }, body
  });
  return { env, forwarded, request };
}
test("mobile gateway checks verified Access identity and injects no browser bearer", async () => {
  const { env, forwarded, request } = setup();
  const page = await handleMobileRequest(request("/"), env, keys);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /meta name="qwen-remote-mode" content="access"/);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const status = await handleMobileRequest(request("/api/status"), env, keys);
  assert.equal(status.status, 200);
  assert.equal(forwarded.length, 2);
  assert.equal(new URL(forwarded[0].request.url).hostname, "127.0.0.1");
  assert.equal(new URL(forwarded[0].request.url).port, "18767");
  const data = JSON.stringify({ messages: [{ role: "user", content: "Привет" }] });
  const generate = await handleMobileRequest(request("/api/generate", {
    method: "POST", origin: "https://qwen-mobile.example", body: data, contentType: "application/json"
  }), env, keys);
  assert.equal(generate.status, 200);
  assert.equal(forwarded.length, 3);
  assert.equal(forwarded[2].body, data);
});
test("gateway fails closed without Access JWT, wrong email/audience/signature or CSRF", async () => {
  const { env, forwarded, request } = setup();
  for (const assertion of [null, token({ email: "intruder@example.test" }), token({ aud: "wrong-aud" }),
    token({ iss: "https://evil.cloudflareaccess.com" }),
    token({ exp: 1 }), token().slice(0, -5) + "AAAAA"]) {
    assert.equal((await handleMobileRequest(request("/api/status", { assertion }), env, keys)).status, 401);
  }
  assert.equal((await handleMobileRequest(request("/api/load", { method: "POST",
    origin: "https://another.example" }), env, keys)).status, 403);
  assert.equal((await handleMobileRequest(request("/api/load", { method: "POST" }), env, keys)).status, 403);
  assert.equal((await handleMobileRequest(request("/api/load", { method: "GET" }), env, keys)).status, 405);
  assert.equal((await handleMobileRequest(request("/api/generate", { method: "POST",
    origin: "https://qwen-mobile.example", body: "{}", contentType: "text/plain" }), env, keys)).status, 415);
  assert.equal((await handleMobileRequest(request("/api/status?debug=1"), env, keys)).status, 404);
  assert.equal(forwarded.length, 0);
});
test("gateway denies unprovisioned origin/key instead of allowing public fallback", async () => {
  const { env, request } = setup();
  delete env.QWEN_MOBILE_SHARED_KEY;
  assert.equal((await handleMobileRequest(request("/"), env, keys)).status, 503);
  env.QWEN_MOBILE_SHARED_KEY = secret;
  delete env.QWEN_MOBILE_ORIGIN;
  assert.equal((await handleMobileRequest(request("/"), env, keys)).status, 503);
});

test("Access certificates are cached for repeated authenticated status polls", async () => {
  const { env, request } = setup();
  const alternate = "https://ktk-cache-test.cloudflareaccess.com";
  env.QWEN_MOBILE_TEAM_DOMAIN = alternate;
  let certFetches = 0;
  const fetchCerts = async url => {
    certFetches++;
    assert.equal(url, alternate + "/cdn-cgi/access/certs");
    return { ok: true, json: async () => ({ keys: [jwk] }) };
  };
  const assertion = token({ iss: alternate });
  for (let i = 0; i < 3; i++) {
    const response = await handleMobileRequest(request("/api/status", { assertion }), env, fetchCerts);
    assert.equal(response.status, 200);
  }
  assert.equal(certFetches, 1, "polling should reuse a fresh issuer-pinned JWKS");
});

test("Cloudflare fetch entrypoint verifies Access with an ExecutionContext argument", async t => {
  const { env, request, forwarded } = setup();
  const issuer = "https://ktk-entrypoint-test.cloudflareaccess.com";
  env.QWEN_MOBILE_TEAM_DOMAIN = issuer;
  const fetchCerts = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, issuer + "/cdn-cgi/access/certs");
    return Response.json({ keys: [jwk] });
  });
  const context = { waitUntil() {}, passThroughOnException() {} };
  const allowed = await worker.fetch(request("/api/status", { assertion: token({ iss: issuer }) }), env, context);
  assert.equal(allowed.status, 200);
  assert.equal(fetchCerts.mock.callCount(), 1);
  assert.equal(forwarded.length, 1);

  const denied = await worker.fetch(request("/api/status", {
    assertion: token({ iss: issuer, email: "intruder@example.test" }),
  }), env, context);
  assert.equal(denied.status, 401);
  assert.equal(forwarded.length, 1);
});

test("browser Access cookie receives the same verification without forwarding credentials", async () => {
  const { env, forwarded } = setup();
  const valid = token();
  const request = (cookie, assertion) => new Request("https://qwen-mobile.example/api/status", {
    headers: { ...(cookie ? { cookie } : {}), ...(assertion ? { "cf-access-jwt-assertion": assertion } : {}) },
  });
  assert.equal((await handleMobileRequest(request("theme=dark; CF_Authorization=" + valid), env, keys)).status, 200);
  for (const [req, reason] of [
    [request(), "session_token_missing"],
    [request("CF_Authorization=" + valid + "; CF_Authorization=other"), "session_cookie_ambiguous"],
    [request("CF_Authorization=" + valid, "invalid-header"), "session_token_invalid"],
    [request("CF_Authorization=" + token({ email: "intruder@example.test" })), "session_owner_mismatch"],
    [request("CF_Authorization=" + token({ aud: "wrong-aud" })), "session_audience_mismatch"],
    [request("CF_Authorization=" + token({ exp: 1 })), "session_time_invalid"],
    [request("CF_Authorization=" + token({ iss: "https://other.cloudflareaccess.com" })), "session_issuer_mismatch"],
    [request("CF_Authorization=" + valid.slice(0, -5) + "AAAAA"), "session_signature_invalid"],
  ]) {
    const response = await handleMobileRequest(req, env, keys);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "access_denied", reason });
  }
  assert.equal(forwarded.length, 1);
});

test("Workers runtime fetches the pinned Access JWKS without following redirects", async t => {
  const issuer = "https://ktk-workerd-access-test.cloudflareaccess.com";
  const redirectIssuer = "https://ktk-workerd-redirect-test.cloudflareaccess.com";
  const script = await readFile(new URL("./mobile-chat-worker.mjs", import.meta.url), "utf8");
  let certRequests = 0;
  let originRequests = 0;
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: "ktk-mobile-access-workerd", modules: true, script,
    compatibilityDate: "2026-11-17", compatibilityFlags: ["global_fetch_strictly_public"],
    bindings: { QWEN_MOBILE_TEAM_DOMAIN: issuer, QWEN_MOBILE_AUD: audience,
      QWEN_MOBILE_OWNER_EMAIL: "owner@example.test", QWEN_MOBILE_SHARED_KEY: secret },
    outboundService: async request => {
      assert.equal(request.url, issuer + "/cdn-cgi/access/certs");
      certRequests++;
      return Response.json({ keys: [jwk] });
    },
    serviceBindings: { QWEN_MOBILE_ORIGIN: async request => {
      assert.equal(new URL(request.url).pathname, "/api/status");
      originRequests++;
      return Response.json({ state: "unloaded" });
    } },
  }));
  t.after(() => mf.dispose());
  const authorized = await mf.dispatchFetch("https://qwen-mobile.example/api/status", {
    headers: { "cf-access-jwt-assertion": token({ iss: issuer }) },
  });
  assert.equal(authorized.status, 200, await authorized.clone().text());
  assert.equal(certRequests, 1);
  assert.equal(originRequests, 1);

  const { env, request, forwarded } = setup();
  env.QWEN_MOBILE_TEAM_DOMAIN = redirectIssuer;
  const refused = await handleMobileRequest(request("/api/status", {
    assertion: token({ iss: redirectIssuer }),
  }), env, async (url, options) => {
    assert.equal(url, redirectIssuer + "/cdn-cgi/access/certs");
    assert.equal(options.redirect, "manual");
    return Response.redirect("https://unexpected.example/certs", 302);
  });
  assert.equal(refused.status, 401);
  assert.equal((await refused.json()).reason, "access_certificates_unavailable");
  assert.equal(forwarded.length, 0);
});
