import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { TextDecoder } from "node:util";
import { randomUUID } from "node:crypto";
import { openMobileStore } from "./mobile-chat-store.mjs";
import { chatHtml, chatScript, chatStyle, chatManifest, chatIcon } from "./local-chat-ui.mjs";

const LOOPBACK = "127.0.0.1";
const SKEW_SECONDS = 45;
const OWNER = Object.freeze({ ownerApproved: true });
const ASSETS = new Map([
  ["/", [chatHtml, "text/html; charset=utf-8"]],
  ["/chat.js", [chatScript, "text/javascript; charset=utf-8"]],
  ["/chat.css", [chatStyle, "text/css; charset=utf-8"]],
  ["/manifest.webmanifest", [chatManifest, "application/manifest+json; charset=utf-8"]],
  ["/icon.svg", [chatIcon, "image/svg+xml; charset=utf-8"]]
]);
const API = new Set(["/api/status", "/api/load", "/api/unload", "/api/generate", "/api/history", "/api/generation", "/api/stop", "/api/inference", "/api/events"]);
const GET_API = new Set(["/api/status", "/api/history", "/api/generation", "/api/inference", "/api/events"]);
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
  if (used.has(nonce)) return false;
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
export async function startMobileChatOrigin({ lifecycle, sharedKey, port = 18767, clock = Date.now,
  storeFile = ":memory:" } = {}) {
  if (!lifecycle || typeof lifecycle.status !== "function" ||
      typeof lifecycle.load !== "function" || typeof lifecycle.unload !== "function" ||
      typeof lifecycle.generate !== "function" || typeof lifecycle.canUnload !== "function") {
    throw Error("mobile_origin_lifecycle_required");
  }
  const key = decodeKey(sharedKey);
  const used = new Map();
  let closing = false;
  let authority;
  let store, running = null;
  const subscriptions = new Set();
  const history = () => store.get("history") || { revision: 0, items: [], activeId: "" };
  const jobView = () => {
    const job = store.get("generation");
    return job ? { ...job, ...store.output(job.id) } : null;
  };
  const server = createServer({ requestTimeout: 0, headersTimeout: 10_000, maxHeaderSize: 8192 },
    async (request, response) => {
      const { method, url: path, headers } = request;
      if (headers.host !== authority || !/^(?:GET|POST)$/.test(method) ||
          !(ASSETS.has(path) || API.has(path)) ||
          (method === "POST" && !API.has(path)) ||
          (method === "GET" && API.has(path) && !GET_API.has(path)) ||
          headers.origin !== undefined) {
        return write(response, 403, { error: "mobile_origin_request_denied" });
      }
      let body;
      try { body = await readBounded(request); }
      catch (error) { return write(response, error?.status || 400, { error: error?.code || "invalid_body" }); }
      if (!verifySignature({ headers, method, path, body, key, used, clock })) {
        return write(response, 403, { error: "mobile_origin_auth_denied" });
      }
      // Preserve the short anti-replay window across origin process restarts.
      try { store.put("replay", [...used]); }
      catch { return write(response, 503, { error: "mobile_store_unavailable" }); }
      if (closing) return write(response, 503, { error: "mobile_origin_closing" });
      try {
        if (method === "GET" && path === "/api/events") {
          response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff", "Content-Security-Policy": CSP, "Referrer-Policy": "no-referrer" });
          response.flushHeaders();
          let lastVersion = "", lastId = "", textLength = 0, reasoningLength = 0;
          const sendUpdate = () => {
            try {
              const meta = store.get("generation");
              const version = meta ? meta.id + ":" + meta.state + ":" + (running?.sequence || 0) : "none";
              if (version === lastVersion) return;
              lastVersion = version;
              const job = jobView();
              if (!job) return;
              const replace = lastId !== job.id;
              if (replace) { textLength = 0; reasoningLength = 0; }
              const { text, reasoning, ...metadata } = job;
              const event = { ...metadata, replace, textDelta: text.slice(textLength), reasoningDelta: reasoning.slice(reasoningLength) };
              lastId = job.id; textLength = text.length; reasoningLength = reasoning.length;
              if (!response.write("data: " + JSON.stringify(event) + "\n\n")) response.end();
            } catch { response.end(); }
          };
          const updates = setInterval(sendUpdate, 250);
          const heartbeat = setInterval(() => { if (!response.write(": heartbeat\n\n")) response.end(); }, 15000);
          subscriptions.add(response);
          response.once("close", () => { clearInterval(updates); clearInterval(heartbeat); subscriptions.delete(response); });
          sendUpdate();
          return;
        }
        if (method === "GET" && path === "/api/inference") return write(response, 200, await lifecycle.describe());
        if (method === "GET" && path === "/api/history") return write(response, 200, history());
        if (method === "GET" && path === "/api/generation") return write(response, 200, { generation: jobView() });
        if (method === "POST" && path === "/api/history") {
          const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
          if (!value || !Array.isArray(value.items) || !Number.isSafeInteger(value.revision) ||
              typeof value.activeId !== "string" || value.items.some(x => !x || typeof x.id !== "string" ||
                typeof x.title !== "string" || !Array.isArray(x.messages) || x.messages.some(m =>
                  !m || !["user", "assistant"].includes(m.role) || typeof m.content !== "string"))) {
            return write(response, 400, { error: "mobile_history_invalid" });
          }
          if (running) return write(response, 409, { error: "mobile_generation_active" });
          const result = store.transaction(() => {
            if (history().revision !== value.revision) return null;
            const next = { revision: value.revision + 1, items: value.items, activeId: value.activeId };
            store.put("history", next); return next;
          });
          return result ? write(response, 200, result) : write(response, 409, { error: "mobile_history_conflict" });
        }
        if (method === "POST" && path === "/api/stop" && body.length === 0) {
          running?.controller.abort();
          return write(response, 200, { stopping: Boolean(running) });
        }
        if (method === "POST" && path === "/api/generation") {
          const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
          if (!value || typeof value.conversationId !== "string" ||
              typeof value.requestId !== "string" || !/^[0-9a-f-]{36}$/.test(value.requestId)) {
            return write(response, 400, { error: "mobile_generation_invalid" });
          }
          const old = store.get("request:" + value.requestId);
          if (old) return write(response, 200, old); // Lost response retry never generates twice.
          if (running) return write(response, 409, { error: "mobile_generation_active" });
          const snapshot = history(), conversation = snapshot.items.find(x => x.id === value.conversationId);
          if (!conversation || !conversation.messages.length || conversation.messages.at(-1).role !== "user") {
            return write(response, 400, { error: "mobile_generation_invalid" });
          }
          const job = { id: randomUUID(), requestId: value.requestId, conversationId: value.conversationId,
            state: "running", startedAt: clock(), parameters: value.parameters || {} };
          store.transaction(() => { store.put("generation", job); store.put("request:" + value.requestId, { id: job.id }); });
          const controller = new AbortController();
          running = { controller, sequence: 0 };
          let seq = 0;
          void (async () => {
            try {
              const result = await lifecycle.generate({ messages: conversation.messages.map(({ role, content }) => ({ role, content })),
                parameters: job.parameters, signal: controller.signal,
                onDelta: delta => {
                  store.append(job.id, seq++, { text: delta.text || "", reasoning: delta.reasoning || "" });
                  running.sequence = seq;
                } });
              // Non-streaming test adapters may return one complete answer.
              if (!seq) store.append(job.id, seq++, { text: result.text, reasoning: result.reasoning || "" });
              job.state = "completed"; job.finish_reason = result.finish_reason; job.usage = result.usage;
              job.timings = result.timings;
              job.runtime_observation = result.runtime_observation;
            } catch (error) {
              job.state = controller.signal.aborted ? "stopped" : "error";
              job.error = controller.signal.aborted ? undefined : error?.code === "sc117_lifecycle_context_exhausted"
                ? "sc117_lifecycle_context_exhausted" : "mobile_generation_failed";
            } finally {
              job.endedAt = clock();
              try {
                store.transaction(() => {
                  const output = store.output(job.id), latest = history();
                  const target = latest.items.find(x => x.id === job.conversationId);
                  if (target) { target.messages.push({ role: "assistant", content: output.text, reasoning: output.reasoning,
                    generationId: job.id, state: job.state }); latest.revision++; store.put("history", latest); }
                  store.put("generation", job);
                });
              } finally { running = null; }
            }
          })().catch(() => { /* Disk failures leave an explicitly recoverable interrupted record; no raw errors/secrets logged. */ });
          return write(response, 202, { id: job.id });
        }
        if (method === "GET" && ASSETS.has(path)) {
          const [data, type] = ASSETS.get(path);
          return write(response, 200, data, type);
        }
        if (method === "GET" && path === "/api/status") {
          return write(response, 200, { ...lifecycle.status(), can_unload: lifecycle.canUnload() });
        }
        if (method === "POST" && path === "/api/load") {
          const runtimeOptions = body.length ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) : {};
          return write(response, 200, await lifecycle.load(body.length ? { ...OWNER, runtimeOptions } : OWNER));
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
  try {
    store = openMobileStore(storeFile, sharedKey);
    for (const [nonce, expiry] of store.get("replay") || []) used.set(nonce, expiry);
    const previous = store.get("generation");
    if (previous?.state === "running") {
      previous.state = "interrupted"; previous.endedAt = clock();
      store.transaction(() => {
        const latest = history(), target = latest.items.find(x => x.id === previous.conversationId);
        if (target && !target.messages.some(x => x.generationId === previous.id)) {
          const output = store.output(previous.id);
          target.messages.push({ role: "assistant", content: output.text, reasoning: output.reasoning,
            generationId: previous.id, state: "interrupted" });
          latest.revision++; store.put("history", latest);
        }
        store.put("generation", previous);
      });
    }
  } catch (error) { store?.close(); await new Promise(resolve => server.close(resolve)); throw error; }
  return {
    url: "http://" + authority,
    async close() {
      if (closing) return true;
      if (lifecycle.status().state !== "unloaded") return false;
      closing = true;
      for (const response of subscriptions) response.end();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      store.close();
      return true;
    }
  };
}
