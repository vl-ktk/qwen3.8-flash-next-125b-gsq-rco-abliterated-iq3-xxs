import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import path from "node:path";

// SQLite supplies atomic commits and crash recovery. Contents are encrypted with
// a purpose-specific key; the protected origin key is never stored in this DB.
export function openMobileStore(filename, sharedKey) {
  if (filename !== ":memory:") {
    for (let p = path.resolve(filename); ; p = path.dirname(p)) {
      try { if (lstatSync(p).isSymbolicLink()) throw Error("mobile_store_link_denied"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (path.dirname(p) === p) break;
    }
  }
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(sharedKey, "base64url"),
    Buffer.alloc(0), "KTK mobile history v1", 32));
  const seal = (name, value) => {
    const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(name));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), bytes]);
  };
  const unseal = (name, value) => {
    const b = Buffer.from(value), cipher = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
    cipher.setAAD(Buffer.from(name)); cipher.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString("utf8"));
  };
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS documents (name TEXT PRIMARY KEY, value BLOB NOT NULL); CREATE TABLE IF NOT EXISTS chunks (job TEXT, seq INTEGER, value BLOB NOT NULL, PRIMARY KEY(job,seq));");
  const read = db.prepare("SELECT value FROM documents WHERE name=?");
  const write = db.prepare("INSERT INTO documents VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value");
  const get = name => { const row = read.get(name); return row ? unseal(name, row.value) : null; };
  const put = (name, value) => write.run(name, seal(name, value));
  return {
    get, put,
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try { const result = fn(); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    append(job, seq, delta) {
      db.prepare("INSERT INTO chunks VALUES (?,?,?)").run(job, seq, seal(job + ":" + seq, delta));
    },
    output(job) {
      let text = "", reasoning = "";
      for (const row of db.prepare("SELECT seq,value FROM chunks WHERE job=? ORDER BY seq").iterate(job)) {
        const delta = unseal(job + ":" + row.seq, row.value);
        text += delta.text; reasoning += delta.reasoning;
      }
      return { text, reasoning };
    },
    close() { db.close(); key.fill(0); }
  };
}
