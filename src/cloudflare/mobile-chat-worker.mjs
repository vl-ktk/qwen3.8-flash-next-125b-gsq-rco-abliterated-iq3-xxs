// Source-only mobile gateway. Deploy as a SEPARATE Access-protected Worker;
// never attach it to the existing MCP Worker or reuse its gateway key.
const TYPES = Object.freeze({
  "/": "text/html; charset=utf-8",
  "/chat.js": "text/javascript; charset=utf-8",
  "/chat.css": "text/css; charset=utf-8",
  "/manifest.webmanifest": "application/manifest+json; charset=utf-8",
  "/icon.svg": "image/svg+xml; charset=utf-8",
});
const API = new Set(["/api/status", "/api/load", "/api/unload", "/api/generate", "/api/history", "/api/generation", "/api/stop", "/api/inference", "/api/events"]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; manifest-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const encoder = new TextEncoder();
const JWKS_CACHE_MS = 300000;
// Per-isolate short-lived cache avoids fetching Access certs on every 1.4s UI status poll.
let jwksCache = null;
async function fetchTrustedKeys(domain, kid, fetchKeys) {
  const now = Date.now();
  const old = jwksCache?.domain === domain ? jwksCache : null;
  if (old && old.expires > now && (old.keys.some(x => x.kid === kid) || now - old.fetched < 10000)) {
    return old.keys;
  }
  // Workers supports manual redirects. The status check below rejects all 3xx.
  const response = await fetchKeys(domain + "/cdn-cgi/access/certs", {
    redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(6000)
  });
  if (!response.ok) return null;
  const keys = (await response.json())?.keys;
  if (!Array.isArray(keys) || keys.length > 30) return null;
  jwksCache = { domain, keys, fetched: now, expires: now + JWKS_CACHE_MS };
  return keys;
}
const makeResponse = (status, error, reason) => new Response(JSON.stringify(reason ? { error, reason } : { error }), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": CSP, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" },
});
function decode(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const bytes = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    return bytes.length ? bytes : null;
  } catch { return null; }
}
function base64url(bytes) {
  let value = "";
  for (const byte of bytes) value += String.fromCharCode(byte);
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function configured(env) {
  return typeof env.QWEN_MOBILE_TEAM_DOMAIN === "string" &&
    /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.QWEN_MOBILE_TEAM_DOMAIN) &&
    /^[a-zA-Z0-9_-]{16,128}$/.test(env.QWEN_MOBILE_AUD ?? "") &&
    typeof env.QWEN_MOBILE_OWNER_EMAIL === "string" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.QWEN_MOBILE_OWNER_EMAIL) &&
    typeof env.QWEN_MOBILE_SHARED_KEY === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(env.QWEN_MOBILE_SHARED_KEY) &&
    decode(env.QWEN_MOBILE_SHARED_KEY)?.length === 32 &&
    typeof env.QWEN_MOBILE_ORIGIN?.fetch === "function";
}
function readAccessAssertion(headers) {
  const assertion = headers.get("cf-access-jwt-assertion");
  if (assertion !== null) return { assertion };
  const cookies = (headers.get("cookie") ?? "").split(";");
  const candidates = cookies.map(piece => piece.trim()).filter(piece => piece.startsWith("CF_Authorization="));
  if (candidates.length > 1) return { reason: "session_cookie_ambiguous" };
  if (!candidates.length) return { reason: "session_token_missing" };
  return { assertion: candidates[0].slice("CF_Authorization=".length) };
}
async function verifyAccess(assertion, env, fetchKeys) {
  if (typeof assertion !== "string" || assertion.length > 8192) return "session_token_invalid";
  const parts = assertion.split(".");
  if (parts.length !== 3) return "session_token_invalid";
  const headBytes = decode(parts[0]), claimsBytes = decode(parts[1]), signature = decode(parts[2]);
  if (!headBytes || !claimsBytes || !signature) return "session_token_invalid";
  let head, claims;
  try {
    head = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(headBytes));
    claims = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(claimsBytes));
  } catch { return "session_token_invalid"; }
  if (head?.alg !== "RS256" || typeof head.kid !== "string" || !/^[\w-]{1,160}$/.test(head.kid)) return "session_token_invalid";
  try {
    // Issuer is fixed by deployment config, never derived from untrusted JWT.
    const keys = await fetchTrustedKeys(env.QWEN_MOBILE_TEAM_DOMAIN, head.kid, fetchKeys);
    if (!keys) return "access_certificates_unavailable";
    const jwk = keys.find(k => k.kid === head.kid && k.kty === "RSA" && k.alg !== "none");
    if (!jwk || typeof jwk.n !== "string" || typeof jwk.e !== "string") return "access_signing_key_unavailable";
    const key = await crypto.subtle.importKey("jwk", {
      kty: "RSA", n: jwk.n, e: jwk.e, ext: true, key_ops: ["verify"], alg: "RS256"
    }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, encoder.encode(parts[0] + "." + parts[1]))) {
      return "session_signature_invalid";
    }
  } catch { return "access_verification_unavailable"; }
  if (claims?.iss !== env.QWEN_MOBILE_TEAM_DOMAIN) return "session_issuer_mismatch";
  if (claims.aud !== env.QWEN_MOBILE_AUD && (!Array.isArray(claims.aud) || !claims.aud.includes(env.QWEN_MOBILE_AUD))) {
    return "session_audience_mismatch";
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= now ||
      typeof claims.iat !== "number" || claims.iat > now + 60 ||
      (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > now))) {
    return "session_time_invalid";
  }
  if (typeof claims.email !== "string" || claims.email.toLowerCase() !== env.QWEN_MOBILE_OWNER_EMAIL.toLowerCase()) {
    return "session_owner_mismatch";
  }
  return null;
}
async function signedHeaders(method, path, body, secret) {
  const time = String(Math.floor(Date.now() / 1000));
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const digest = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(body))));
  const payload = ["QWEN-MOBILE-V1", time, nonce, method, path, digest].join("\n");
  const key = await crypto.subtle.importKey("raw", decode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload))));
  return { "x-qwen-mobile-time": time, "x-qwen-mobile-nonce": nonce, "x-qwen-mobile-signature": signature };
}
export async function handleMobileRequest(request, env, fetchKeys = fetch) {
  if (!configured(env)) return makeResponse(503, "mobile_gateway_not_configured");
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.search || (url.pathname !== "/" && !API.has(url.pathname) && !Object.hasOwn(TYPES, url.pathname))) {
    return makeResponse(404, "not_found");
  }
  const isPost = request.method === "POST" && ["/api/load", "/api/unload", "/api/generate", "/api/history", "/api/generation", "/api/stop"].includes(url.pathname);
  const isGet = request.method === "GET" && (url.pathname === "/" || Object.hasOwn(TYPES, url.pathname) || ["/api/status", "/api/history", "/api/generation", "/api/inference", "/api/events"].includes(url.pathname));
  if (!isPost && !isGet) return makeResponse(405, "method_not_allowed");
  if (request.headers.has("origin") && request.headers.get("origin") !== url.origin) return makeResponse(403, "origin_denied");
  if (isPost && request.headers.get("origin") !== url.origin) return makeResponse(403, "origin_denied");
  const session = readAccessAssertion(request.headers);
  const denial = session.reason ?? await verifyAccess(session.assertion, env, fetchKeys);
  if (denial) return makeResponse(401, "access_denied", denial);
  let body = "";
  if (isPost) {
    if (["/api/generate", "/api/history", "/api/generation"].includes(url.pathname) && request.headers.get("content-type") !== "application/json") {
      return makeResponse(415, "invalid_content_type");
    }
    const sizeHeader = request.headers.get("content-length");
    if (sizeHeader !== null && (!/^\d+$/.test(sizeHeader))) {
      return makeResponse(413, "message_too_large");
    }
    try {
      const reader = request.body?.getReader();
      const chunks = [];
      let size = 0;
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          chunks.push(value);
        }
      }
      const all = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
      if (!["/api/generate", "/api/history", "/api/generation", "/api/load"].includes(url.pathname) && size) return makeResponse(400, "unexpected_body");
      body = new TextDecoder("utf-8", { fatal: true }).decode(all);
    } catch { return makeResponse(400, "invalid_body"); }
  }
  const headers = new Headers(await signedHeaders(request.method, url.pathname, body, env.QWEN_MOBILE_SHARED_KEY));
  if (body) headers.set("content-type", "application/json");
  let upstream;
  try {
    upstream = await env.QWEN_MOBILE_ORIGIN.fetch(new Request("http://127.0.0.1:18767" + url.pathname,
      { method: request.method, headers, body: body || undefined, redirect: "manual" }));
  } catch { return makeResponse(503, "origin_unavailable"); }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel();
    return makeResponse(502, "origin_redirect_denied");
  }
  const responseHeaders = new Headers({
    "content-type": url.pathname === "/api/events" && upstream.ok ? "text/event-stream; charset=utf-8" : TYPES[url.pathname] ?? "application/json; charset=utf-8", "cache-control": "no-store",
    "content-security-policy": CSP, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff"
  });
  if (url.pathname === "/" && upstream.ok) {
    const html = await upstream.text();
    if (!html.includes("<head>")) return makeResponse(502, "invalid_origin_page");
    return new Response(html.replace("<head>", '<head><meta name="qwen-remote-mode" content="access">'),
      { status: upstream.status, headers: responseHeaders });
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
export default {
  fetch(request, env) {
    // Cloudflare passes its ExecutionContext separately from the JWKS fetcher.
    return handleMobileRequest(request, env);
  },
};
