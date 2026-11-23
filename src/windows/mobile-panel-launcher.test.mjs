import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { launchMobilePanel, readMobileKey, validateMobileUser } from "./mobile-panel/launcher.mjs";

const LOCAL = "C:\\Users\\Alex\\AppData\\Local";
const MEDIUM = "INTERACTIVE,S-1-5-4; Mandatory Label\\Medium Mandatory Level,S-1-16-8192";
const HIGH = "INTERACTIVE,S-1-5-4; Mandatory Label\\High Mandatory Level,S-1-16-12288";
const SECRET = Buffer.alloc(32, 43).toString("base64url");
const inspect = async location => ({
  isDirectory: () => !location.endsWith("mobile-origin.key"),
  isFile: () => location.endsWith("mobile-origin.key"),
  isSymbolicLink: () => false,
  size: location.endsWith("mobile-origin.key") ? SECRET.length : 0
});
const read = async () => SECRET;

test("original-user launcher starts only a listener and never starts model", async () => {
  let created = 0;
  let startCount = 0;
  let captured;
  const engine = () => {
    created++;
    return {
      start: async () => { startCount++; return {}; },
      verify: async () => {},
      stop: async () => ({ state: "stopped" }),
      generate: async () => ({ text: "answer" })
    };
  };
  const result = await launchMobilePanel({
    platform: "win32", arch: "x64", localAppData: LOCAL,
    groups: async () => MEDIUM, inspect, read, engine,
    startOrigin: async options => {
      captured = options;
      return { url: "http://127.0.0.1:18767", close: async () => true };
    }
  });
  assert.equal(created, 1);
  assert.equal(startCount, 0);
  assert.equal(captured.port, 18767);
  assert.equal(captured.sharedKey, SECRET);
  assert.equal(result.lifecycle.status().state, "unloaded");
  assert.equal(result.panel.url, "http://127.0.0.1:18767");
});

test("original-user preflight rejects service, high integrity, non-Windows, and unverified tokens", () => {
  assert.equal(validateMobileUser({ platform: "win32", arch: "x64", localAppData: LOCAL, groups: MEDIUM }), true);
  for (const groups of [HIGH, "", "INTERACTIVE,S-1-5-4", "MEDIUM,S-1-16-8192"]) {
    assert.throws(() => validateMobileUser({
      platform: "win32", arch: "x64", localAppData: LOCAL, groups
    }), /mobile_runner_non_elevated_interactive_token_required/);
  }
  for (const overrides of [
    { platform: "linux" }, { arch: "ia32" },
    { localAppData: "C:\\Windows\\ServiceProfiles\\LocalService\\AppData\\Local" },
    { localAppData: "." }
  ]) {
    assert.throws(() => validateMobileUser({
      platform: "win32", arch: "x64", localAppData: LOCAL, groups: MEDIUM, ...overrides
    }), /mobile_runner_original_user_required/);
  }
});

test("key file path is fixed and symlinks/invalid data are rejected", async () => {
  const seen = [];
  assert.equal(await readMobileKey(LOCAL, {
    inspect: async p => { seen.push(p); return inspect(p); }, read
  }), SECRET);
  assert.deepEqual(seen, [
    path.win32.join(LOCAL, "KTK"),
    path.win32.join(LOCAL, "KTK", "LocalAI"),
    path.win32.join(LOCAL, "KTK", "LocalAI", "mobile-origin.key")
  ]);
  await assert.rejects(readMobileKey(LOCAL, {
    inspect: async location => ({ ...(await inspect(location)), isSymbolicLink: () => true }),
    read
  }), /mobile_runner_directory_untrusted/);
  await assert.rejects(readMobileKey(LOCAL, { inspect, read: async () => "bad" }),
    /mobile_runner_key_untrusted/);
  await assert.rejects(readMobileKey(LOCAL, {
    inspect: async p => p.endsWith("mobile-origin.key")
      ? { ...await inspect(p), size: 200 } : inspect(p),
    read
  }), /mobile_runner_key_untrusted/);
});
