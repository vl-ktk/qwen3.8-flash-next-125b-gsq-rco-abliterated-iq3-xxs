import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { TextDecoder } from "node:util";
import { chatHtml, chatScript, chatStyle, chatManifest, chatIcon } from "./local-chat-ui.mjs";

const LOOPBACK = "127.0.0.1";
const MAX_BODY = 131072;
const SKEW_SECONDS = 45;
const OWNER = Object.freeze({ ownerApproved: true });
const ASSETS = new Map([
  ["/", [chatHtml, "text/html; charset=utf-8"]],
  ["/chat.js", [chatScript, "text/javascript; charset=utf-8"]],
  ["/chat.css", [chatStyle, "text/css; charset=utf-8"]],
  ["/manifest.webmanifest", [chatManifest, "application/manifest+json; charset=utf-8"]],
  ["/icon.svg", [chatIcon, "image/svg+xml; charset=utf-8"]]
]);
const API = new Set(["/api/status", "/api/load", "/api/unload", "/api/generate"]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; manifest-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const fail = (status, code) => ({ status, code });
function write(response, status, value, type = "application/json; charset=utf-8") {
  response.writeHead(status, {
    "Content-Type": type, "Cache-Control": "no-store", "Content-Security-Policy": CSP,
    "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"
  });
  response.end(type.startsWith("application/json") ? JSON.stringify(value) : value);
}
function decodeKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw Error("mobile_origin_key_invalid");
  const key = Buffer.from(value, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== value) throw Error("mobile_origin_key_invalid");
  return key;
}
async function readBounded(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw fail(413, "message_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function verifySignature({ headers, method, path, body, key, used, clock }) {
  const stamp = headers["x-qwen-mobile-time"], nonce = headers["x-qwen-mobile-nonce"];
  const mac = headers["x-qwen-mobile-signature"];
  if (typeof stamp !== "string" || !/^\d{10}$/.test(stamp) ||
      typeof nonce !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(nonce) ||
      typeof mac !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(mac)) return false;
  const now = Math.floor(clock() / 1000);
  if (Math.abs(now - Number(stamp)) > SKEW_SECONDS) return false;
  for (const [n, expiry] of used) if (expiry < now) used.delete(n);
  if (used.has(nonce) || used.size >= 2048) return false;
  const digest = createHash("sha256").update(body).digest("base64url");
  const value = ["QWEN-MOBILE-V1", stamp, nonce, method, path, digest].join("\n");
  const expected = createHmac("sha256", key).update(value).digest();
  const actual = Buffer.from(mac, "base64url");
  if (actual.length !== expected.length || actual.toString("base64url") !== mac ||
      !timingSafeEqual(actual, expected)) return false;
  used.set(nonce, now + SKEW_SECONDS * 2);
  return true;
}
function decodeMessages(bytes) {
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { throw fail(400, "local_chat_invalid_message"); }
  if (!value || Object.keys(value).join() !== "messages" || !Array.isArray(value.messages)) {
    throw fail(400, "local_chat_invalid_message");
  }
  return value.messages;
}
// Run under the non-elevated ORIGINAL Windows user, not the KTK LocalService.
// A dedicated Access-protected Cloudflare Worker uses a separate 32-byte key.
// Binding remains loopback even though cloudflared may route VPC traffic here.
export async function startMobileChatOrigin({ lifecycle, sharedKey, port = 18767, clock = Date.now } = {}) {
  if (!lifecycle || typeof lifecycle.status !== "function" ||
      typeof lifecycle.load !== "function" || typeof lifecycle.unload !== "function" ||
      typeof lifecycle.generate !== "function" || typeof lifecycle.canUnload !== "function") {
    throw Error("mobile_origin_lifecycle_required");
  }
  const key = decodeKey(sharedKey);
  const used = new Map();
  let closing = false;
  let authority;
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 8192 },
    async (request, response) => {
      const { method, url: path, headers } = request;
      if (headers.host !== authority || !/^(?:GET|POST)$/.test(method) ||
          !(ASSETS.has(path) || API.has(path)) ||
          (method === "POST" && !["/api/load", "/api/unload", "/api/generate"].includes(path)) ||
          (method === "GET" && API.has(path) && path !== "/api/status") ||
          headers.origin !== undefined) {
        return write(response, 403, { error: "mobile_origin_request_denied" });
      }
      let body;
      try { body = await readBounded(request); }
      catch (error) { return write(response, error?.status || 400, { error: error?.code || "invalid_body" }); }
      if (!verifySignature({ headers, method, path, body, key, used, clock })) {
        return write(response, 403, { error: "mobile_origin_auth_denied" });
      }
      if (closing) return write(response, 503, { error: "mobile_origin_closing" });
      try {
        if (method === "GET" && ASSETS.has(path)) {
          const [data, type] = ASSETS.get(path);
          return write(response, 200, data, type);
        }
        if (method === "GET" && path === "/api/status") {
          return write(response, 200, { ...lifecycle.status(), can_unload: lifecycle.canUnload() });
        }
        if (method === "POST" && path === "/api/load" && body.length === 0) {
          return write(response, 200, await lifecycle.load(OWNER));
        }
        if (method === "POST" && path === "/api/unload" && body.length === 0) {
          return write(response, 200, await lifecycle.unload(OWNER));
        }
        if (method === "POST" && path === "/api/generate" && headers["content-type"] === "application/json") {
          return write(response, 200, await lifecycle.generate({ messages: decodeMessages(body) }));
        }
        return write(response, 400, { error: "mobile_origin_invalid_request" });
      } catch (error) {
        const code = typeof error?.code === "string" &&
          /^(?:sc117_[a-z0-9_]{1,74}|model_not_loaded)$/.test(error.code)
          ? error.code : error?.status === 400 ? "local_chat_invalid_message" : "mobile_origin_operation_failed";
        return write(response, error?.status === 400 ? 400 : 409, { error: code });
      }
    });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOOPBACK, resolve);
  });
  authority = LOOPBACK + ":" + server.address().port;
  return {
    url: "http://" + authority,
    async close() {
      if (closing) return true;
      if (lifecycle.status().state !== "unloaded") return false;
      closing = true;
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      return true;
    }
  };
}
