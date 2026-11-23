import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openMobileStore } from "./mobile-chat-store.mjs";

test("encrypted SQLite preserves thousands of messages, rolls back failed writes and reopens", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-mobile-db-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "history.sqlite"), key = Buffer.alloc(32, 41).toString("base64url");
  const value = { items: Array.from({ length: 1001 }, (_, i) => ({ id: i, messages: [
    { role: "user", content: "private original " + i }, { role: "assistant", content: "ответ " + i }
  ] })) };
  let db = openMobileStore(file, key);
  db.transaction(() => db.put("history", value));
  assert.throws(() => db.transaction(() => { db.put("history", {}); throw Error("disk operation failed"); }));
  for (let i = 0; i < 1000; i++) db.append("job", i, { text: "🙂 " + i + "\n", reasoning: "r" });
  const output = db.output("job");
  db.close();
  db = openMobileStore(file, key);
  assert.deepEqual(db.get("history"), value);
  assert.deepEqual(db.output("job"), output);
  db.close();
  const bytes = await readFile(file);
  assert.equal(bytes.includes(Buffer.from("private original")), false);
  assert.equal(bytes.includes(Buffer.from(key)), false);
  db = openMobileStore(file, Buffer.alloc(32, 42).toString("base64url"));
  assert.throws(() => db.get("history"), /authenticate|authenticat/i);
  db.close();
});
