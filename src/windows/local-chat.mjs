import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { chatHtml, chatScript, chatStyle, chatManifest, chatIcon } from "./local-chat-ui.mjs";

const LOOPBACK = "127.0.0.1";
const MAX_BODY = 131_072;
const OWNER = Object.freeze({ ownerApproved: true });

function send(response, status, value, type = "application/json; charset=utf-8") {
  response.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; manifest-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(type.startsWith("application/json") ? JSON.stringify(value) : value);
}

async function readMessages(request) {
  if (request.headers["content-type"] !== "application/json") throw new Error();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) throw new Error();
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!input || Object.keys(input).join() !== "messages") throw new Error();
  return input.messages;
}

// 18765 belongs to the privileged KTK updater; the user panel is separate.
export async function startLocalChat({ lifecycle, port = 18766 } = {}) {
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  let authority, origin;
  let closing = false;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 }, async (request, response) => {
    const { method, url, headers } = request;
    if (headers.host !== authority || (headers.origin !== undefined && headers.origin !== origin)) {
      send(response, 403, { error: "local_chat_origin_denied" });
      return;
    }
    if (method === "GET") {
      if (url === "/") return send(response, 200, chatHtml, "text/html; charset=utf-8");
      if (url === "/chat.js") return send(response, 200, chatScript, "text/javascript; charset=utf-8");
      if (url === "/chat.css") return send(response, 200, chatStyle, "text/css; charset=utf-8");
      if (url === "/manifest.webmanifest") return send(response, 200, chatManifest, "application/manifest+json; charset=utf-8");
      if (url === "/icon.svg") return send(response, 200, chatIcon, "image/svg+xml; charset=utf-8");
    }
    const supplied = Buffer.from(headers.authorization ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) ||
        (method === "POST" && headers.origin !== origin)) {
      send(response, 403, { error: "local_chat_access_denied" });
      return;
    }
    if (closing) return send(response, 503, { error: "local_chat_closing" });
    try {
      if (method === "GET" && url === "/api/status") {
        return send(response, 200, { ...lifecycle.status(), can_unload: lifecycle.canUnload() });
      }
      if (method === "POST" && url === "/api/load") return send(response, 200, await lifecycle.load(OWNER));
      if (method === "POST" && url === "/api/unload") return send(response, 200, await lifecycle.unload(OWNER));
      if (method === "POST" && url === "/api/generate") {
        let messages;
        try { messages = await readMessages(request); }
        catch { return send(response, 400, { error: "local_chat_invalid_message" }); }
        if (closing) return send(response, 503, { error: "local_chat_closing" });
        return send(response, 200, await lifecycle.generate({ messages }));
      }
      return send(response, 404, { error: "local_chat_not_found" });
    } catch (error) {
      const code = typeof error?.code === "string" && /^(?:sc117_[a-z0-9_]{1,74}|model_not_loaded)$/.test(error.code)
        ? error.code : "local_chat_operation_failed";
      return send(response, 409, { error: code });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOOPBACK, resolve);
  });
  authority = `${LOOPBACK}:${server.address().port}`;
  origin = `http://${authority}`;
  return {
    url: `${origin}/#${token}`,
    async close() {
      if (closing) return true;
      if (lifecycle.status().state !== "unloaded") return false;
      closing = true;
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      return true;
    },
  };
}
