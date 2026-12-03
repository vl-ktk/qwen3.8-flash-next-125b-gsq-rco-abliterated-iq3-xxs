import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { chatScript } from "./local-chat-ui.mjs";

// Exercise the shipped browser script, not a duplicate state implementation.
// No network, filesystem writes, real model, GPU or Windows services.
function boot(storage = new Map(), replyText = "<script>alert(1)</script>", remote = false, reasoning = "") {
  class Element {
    constructor(name = "") {
      this.name = name;
      this.children = [];
      this.events = {};
      this.style = {};
      this.attributes = {};
      this.hidden = false;
      this.disabled = false;
      this.textContent = "";
      this.value = "";
      this.scrollHeight = 47;
      this.scrollTop = 0;
      this.scrollHeight = 47;
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(k, v) { this.attributes[k] = v; }
    addEventListener(k, callback) { this.events[k] = callback; }
    focus() { this.focused = true; }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const ids = ["status", "status-dot", "error", "chat", "composer", "message",
    "send", "load", "unload", "settings", "drawer", "scrim", "conversations",
    "active-title", "model-state", "open-drawer", "close-drawer",
    "new-chat", "settings-button", "close-settings", "search", "stop", "parameters", "metrics"];
  const elements = Object.fromEntries(ids.map(id => [id, new Element(id)]));
  elements.drawer.hidden = true; elements.scrim.hidden = true;
  const sessions = new Map();
  const calls = [];
  let remoteHistory = { revision: 0, items: [], activeId: "" }, remoteJob = null;
  let count = 0;
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  };
  const sessionStorage = {
    getItem: key => sessions.get(key) ?? null,
    setItem: (key, value) => sessions.set(key, value)
  };
  const fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (remote && url === "/api/history") {
      if (options.method === "POST") remoteHistory = { ...JSON.parse(options.body), revision: remoteHistory.revision + 1 };
      return { ok: true, json: async () => JSON.parse(JSON.stringify(remoteHistory)) };
    }
    if (remote && url === "/api/generation") {
      if (options.method === "POST") {
        const value = JSON.parse(options.body);
        remoteJob = { id: "job-1", conversationId: value.conversationId, state: "completed", text: replyText };
        remoteHistory.items.find(x => x.id === value.conversationId).messages.push({ role: "assistant", content: replyText, reasoning });
        remoteHistory.revision++;
      }
      return { ok: true, json: async () => ({ generation: remoteJob }) };
    }
    return {
      ok: true, status: 200,
      json: async () => url === "/api/status" ? { state: "loaded", can_unload: true }
        : url === "/api/generate" ? { text: replyText }
        : { state: "loaded" }
    };
  };
  runInNewContext(chatScript, {
    document: {
      getElementById: id => elements[id],
      querySelector: selector => remote && selector === "meta[name=qwen-remote-mode]" ? { content: "access" } : null,
      createElement: tag => new Element(tag)
    },
    location: { hash: "#" + "a".repeat(43), pathname: "/" },
    history: { replaceState() {} },
    crypto: { randomUUID: () => "12345678-1234-1234-1234-" + String(++count).padStart(12, "0") },
    localStorage, sessionStorage, fetch,
    innerWidth: 390,
    navigator: { userAgent: "iPhone" },
    setInterval() {},
    confirm: () => true,
    prompt: () => "Переименованный чат"
  });
  return { elements, sessions, storage, calls };
}

test("mobile history and chat messages work with real browser script, no HTML execution", async () => {
  const app = boot();
  const { elements, calls, storage, sessions } = app;
  await new Promise(resolve => setImmediate(resolve));
  const firstChat = elements.conversations.children[0];
  assert.ok(firstChat);
  assert.equal(elements["active-title"].textContent, "Новый чат");
  assert.equal(elements.message.disabled, false);
  assert.equal(sessions.get("ktk-chat-session"), "a".repeat(43));

  elements.message.value = "Кто ты?";
  await elements.composer.events.submit({ preventDefault() {} });
  const gen = calls.find(call => call.url === "/api/generate");
  assert.ok(gen);
  assert.equal(JSON.parse(gen.options.body).messages[0].content, "Кто ты?");
  assert.equal(elements.chat.children.length, 2);
  // An untrusted model answer must remain inert text, not become DOM markup.
  assert.equal(elements.chat.children[1].children.find(node => node.className === "bubble").textContent, "<script>alert(1)</script>");
  assert.equal(elements["active-title"].textContent, "Кто ты?");
  const serialized = [...storage.values()].join(" ");
  assert.match(serialized, /Кто ты/);
  assert.ok(!serialized.includes("a".repeat(43)), "bearer secret must never be persisted");

  elements["new-chat"].events.click();
  assert.equal(elements.conversations.children.length, 2);
  assert.equal(elements.chat.children.length, 1);
  // Rename using the actual sidebar action and persist across a new page load.
  elements.conversations.children[0].children[1].events.click();
  assert.equal(elements["active-title"].textContent, "Переименованный чат");
  const restored = boot(storage);
  assert.equal(restored.elements["active-title"].textContent, "Переименованный чат");
  assert.equal(restored.elements.conversations.children.length, 2);
  // Delete is always explicit; it does not alter any other conversation.
  restored.elements.conversations.children[0].children[2].events.click();
  assert.equal(restored.elements.conversations.children.length, 1);
});

test("phone panel exposes model controls only on explicit action and never autoloads", async () => {
  const { elements, calls } = boot();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(x => x.url === "/api/load").length, 0);
  elements["settings-button"].events.click();
  assert.equal(elements.settings.open, true);
  await elements.load.events.click();
  assert.equal(calls.filter(x => x.url === "/api/load").length, 1);
  elements["close-settings"].events.click();
  assert.equal(elements.settings.open, false);
});

test("remote Access client uses same-origin API without a local bearer token", async () => {
  const { elements, calls, sessions } = boot(new Map(), "Qwen", true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.message.disabled, false);
  assert.equal(sessions.size, 0, "Access mode must not persist URL fragment bearer");
  elements.message.value = "Привет";
  await elements.composer.events.submit({ preventDefault() {} });
  const generate = calls.find(call => call.url === "/api/generation" && call.options.method === "POST");
  assert.ok(generate);
  assert.equal(generate.options.headers.Authorization, undefined);
  const saved = calls.filter(call => call.url === "/api/history" && call.options.method === "POST").at(-1);
  assert.equal(JSON.parse(saved.options.body).items[0].messages[0].content, "Привет");
});

test("complete history survives restore, new chats and long answers without shell quotas", async () => {
  const items = Array.from({ length: 101 }, (_, i) => ({
    id: "12345678-1234-1234-1234-" + String(i + 100).padStart(12, "0"),
    title: "chat " + i, updatedAt: i,
    messages: i ? [] : Array.from({ length: 2000 }, (_, j) => ({
      role: j % 2 ? "assistant" : "user", content: "original " + j
    }))
  }));
  const storage = new Map([["ktk-qwen-mobile-conversations-v1", JSON.stringify({ items, activeId: items[0].id })]]);
  const longReply = "<script>inert</script>\n" + "unchanged ".repeat(110000);
  const { elements, calls } = boot(storage, longReply);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.conversations.children.length, 101);
  assert.equal(elements.chat.children.length, 2000);
  const input = "  original\n" + "long ".repeat(40000) + "  ";
  elements.message.value = input;
  await elements.composer.events.submit({ preventDefault() {} });
  const sent = JSON.parse(calls.find(x => x.url === "/api/generate").options.body);
  assert.equal(sent.messages.length, 2001);
  assert.equal(sent.messages[0].content, "original 0");
  assert.equal(sent.messages.at(-1).content, input);
  assert.equal(elements.chat.children.at(-1).children.find(node => node.className === "bubble").textContent, longReply);
  const restored = boot(storage);
  assert.equal(restored.elements.chat.children.length, 2002);
  assert.equal(restored.elements.chat.children.at(-1).children.find(node => node.className === "bubble").textContent, longReply);
  restored.elements["new-chat"].events.click();
  assert.equal(restored.elements.conversations.children.length, 102);
  assert.equal(JSON.parse(storage.get("ktk-qwen-mobile-conversations-v1")).items.find(x => x.id === items[0].id).messages.length, 2002);
});

test("remote answer puts reasoning and actions outside the formatted body and keeps raw HTML inert", async () => {
  const { elements } = boot(new Map(), "## Ответ\n\n**Готово** <script>alert(1)</script>\n\n- Пункт\n\n\`\`\`text\nкод\n\`\`\`", true, "Скрыто до раскрытия");
  await new Promise(resolve => setImmediate(resolve));
  elements.message.value = "Проверка";
  await elements.composer.events.submit({ preventDefault() {} });
  const assistant = elements.chat.children[1];
  assert.deepEqual(assistant.children.map(node => node.className), ["entry-label", "reasoning", "bubble formatted", "message-actions"]);
  assert.equal(assistant.children[1].children[0].name, "summary");
  assert.equal(assistant.children[1].children[1].textContent, "Скрыто до раскрытия");
  const body = assistant.children[2];
  assert.deepEqual(body.children.map(node => node.name), ["h4", "p", "ul", "pre"]);
  assert.equal(body.children[1].children[0].name, "strong");
  assert.equal(body.children[1].children[1], " <script>alert(1)</script>");
  assert.equal(body.children[3].children[0].textContent, "код");
  assistant.children[3].children[1].events.click();
  assert.match(body.textContent, /\*\*Готово\*\*/);
});
