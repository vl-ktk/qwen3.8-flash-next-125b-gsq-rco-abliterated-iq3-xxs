export const chatHtml = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Qwen 125B</title>
  <link rel="stylesheet" href="/chat.css">
  <script src="/chat.js" defer></script>
</head>
<body>
  <main>
    <header>
      <div><h1>Qwen 125B</h1><div id="status" role="status">Подключение</div></div>
      <div class="controls"><button id="load" disabled>Загрузить</button><button id="unload" disabled>Выгрузить</button></div>
    </header>
    <section id="chat" role="log" aria-label="История разговора"></section>
    <div id="error" role="alert"></div>
    <form>
      <label for="message">Сообщение</label>
      <div class="compose"><textarea id="message" rows="3" maxlength="16384" required disabled></textarea><button id="send" type="submit" disabled>Отправить</button></div>
    </form>
  </main>
</body>
</html>`;

export const chatStyle = `
:root { color-scheme: dark; font: 16px system-ui, sans-serif; background: #121517; color: #eceff0; }
* { box-sizing: border-box; }
body { margin: 0; padding: 1.5rem; }
main { max-width: 52rem; margin: 0 auto; display: grid; gap: 1rem; }
header,.compose,.controls { display: flex; gap: .65rem; align-items: center; }
header { justify-content: space-between; flex-wrap: wrap; padding-bottom: 1rem; border-bottom: 1px solid #393f43; }
h1 { margin: 0 0 .3rem; font-size: 1.65rem; }
#status { color: #b7c3bd; }
#chat { min-height: 12rem; max-height: 58dvh; overflow-y: auto; display: grid; align-content: start; gap: .8rem; }
article { background: #20272a; border-radius: .8rem; padding: .85rem 1rem; max-width: 90%; justify-self: start; }
article.user { background: #24382e; justify-self: end; }
article p { margin: .3rem 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
#error { color: #ffb9aa; overflow-wrap: anywhere; }
#error:empty { display: none; }
label { display: block; margin-bottom: .4rem; }
textarea { flex: 1; min-width: 0; resize: vertical; background: #20272a; color: inherit; border: 1px solid #535e62; border-radius: .55rem; padding: .7rem; }
button,textarea { font: inherit; }
button { border: 1px solid #52635c; border-radius: .55rem; padding: .6rem .85rem; background: #293932; color: inherit; cursor: pointer; }
button:disabled { opacity: .55; cursor: default; }
button:focus-visible,textarea:focus-visible { outline: 2px solid #85dfac; outline-offset: 2px; }
@media (max-width: 34rem) { body { padding: 1rem; } .compose { align-items: stretch; flex-direction: column; } }
`;

export const chatScript = `
const status = document.querySelector("#status");
const error = document.querySelector("#error");
const chat = document.querySelector("#chat");
const load = document.querySelector("#load");
const unload = document.querySelector("#unload");
const send = document.querySelector("#send");
const message = document.querySelector("#message");
const states = {
  unloaded: "Выгружена", loading: "Загружается", loaded: "Готова к чату",
  busy: "Генерирует ответ", draining: "Завершает ответ перед выгрузкой",
  unloading: "Выгружается", error: "Ошибка модели",
};
const messages = [];
let pending = false;
let updating = false;
let token = location.hash.slice(1);
if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
  sessionStorage.setItem("ktk-chat-session", token);
  history.replaceState(null, "", "/");
} else token = sessionStorage.getItem("ktk-chat-session") ?? "";

async function api(action, method = "GET", body) {
  const headers = { Authorization: "Bearer " + token };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/" + action, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function controls(state, canUnload) {
  status.textContent = states[state] ?? "Связь с локальной панелью потеряна";
  load.disabled = state !== "unloaded";
  unload.disabled = !canUnload;
  send.disabled = pending || state !== "loaded";
  message.disabled = send.disabled;
}

async function refresh() {
  if (updating) return;
  updating = true;
  try {
    const data = await api("status");
    controls(data.state, data.can_unload);
  } catch (failure) {
    controls();
    if (failure.message === "local_chat_access_denied") status.textContent = "Откройте ссылку из окна запуска панели";
  } finally { updating = false; }
}

async function control(action, button) {
  error.textContent = "";
  button.disabled = true;
  try { await api(action, "POST"); }
  catch (failure) { error.textContent = failure.message; }
  finally { await refresh(); }
}

function append(role, text) {
  const item = document.createElement("article");
  item.className = role;
  const author = document.createElement("strong");
  author.textContent = role === "user" ? "Вы" : "Qwen";
  const content = document.createElement("p");
  content.textContent = text;
  item.append(author, content);
  chat.append(item);
  chat.scrollTop = chat.scrollHeight;
}

load.addEventListener("click", () => control("load", load));
unload.addEventListener("click", () => control("unload", unload));
document.querySelector("form").addEventListener("submit", async event => {
  event.preventDefault();
  const text = message.value.trim();
  if (pending || !text || send.disabled) return;
  pending = true;
  send.disabled = true;
  message.disabled = true;
  error.textContent = "";
  const user = { role: "user", content: text };
  const keep = messages.slice(-40);
  while (keep.reduce((size, item) => size + item.content.length, text.length) > 80000) keep.splice(0, 2);
  try {
    const reply = await api("generate", "POST", { messages: [...keep, user] });
    messages.splice(0, messages.length, ...keep, user, { role: "assistant", content: reply.text });
    append("user", text);
    append("assistant", reply.text);
    message.value = "";
  } catch (failure) { error.textContent = failure.message; }
  finally {
    pending = false;
    await refresh();
    message.focus();
  }
});
if (token) {
  refresh();
  setInterval(refresh, 1200);
} else status.textContent = "Откройте ссылку из окна запуска панели";
`;
