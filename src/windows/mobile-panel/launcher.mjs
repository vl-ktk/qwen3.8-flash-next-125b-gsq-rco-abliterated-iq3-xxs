import { readFile, lstat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSc117ManualLifecycle, createSc117StrataEngine } from "../sc117-lifecycle.mjs";
import { startMobileChatOrigin } from "../mobile-chat-origin.mjs";

const exec = promisify(execFile);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const SIDS = /S-1-\d+(?:-\d+){1,15}/g;
const KEY = /^[A-Za-z0-9_-]{43}$/;

// Require an INTERACTIVE, medium-integrity, non-elevated original-user context.
// This is a preflight only; Windows ACL provisioning remains a separate installer gate.
export function validateMobileUser({ platform, arch, localAppData, groups }) {
  if (platform !== "win32" || arch !== "x64" ||
      typeof localAppData !== "string" || !path.win32.isAbsolute(localAppData) ||
      /\\Windows\\(?:ServiceProfiles|System32\\config\\systemprofile)(?:\\|$)/i.test(localAppData)) {
    fail("mobile_runner_original_user_required");
  }
  const sids = new Set(typeof groups === "string" ? groups.match(SIDS) || [] : []);
  if (!sids.has("S-1-5-4") || !sids.has("S-1-16-8192") ||
      [...sids].some(x => /^S-1-16-(?:12\d{3}|16\d{3}|20\d{3})$/.test(x))) {
    fail("mobile_runner_non_elevated_interactive_token_required");
  }
  return true;
}

export async function readMobileKey(localAppData, { inspect = lstat, read = readFile } = {}) {
  const root = path.win32.join(localAppData, "KTK");
  const dir = path.win32.join(root, "LocalAI");
  const name = path.win32.join(dir, "mobile-origin.key");
  for (const p of [root, dir]) {
    const item = await inspect(p);
    if (!item.isDirectory() || item.isSymbolicLink()) fail("mobile_runner_directory_untrusted");
  }
  const file = await inspect(name);
  if (!file.isFile() || file.isSymbolicLink() || file.size < 43 || file.size > 45) {
    fail("mobile_runner_key_untrusted");
  }
  const raw = await read(name, "utf8");
  const key = raw.endsWith("\r\n") ? raw.slice(0, -2) : raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  if (!KEY.test(key) || Buffer.from(key, "base64url").toString("base64url") !== key ||
      Buffer.from(key, "base64url").length !== 32) fail("mobile_runner_key_untrusted");
  return key;
}

async function windowsGroups(systemRoot = process.env.SystemRoot) {
  if (typeof systemRoot !== "string" || !path.win32.isAbsolute(systemRoot)) {
    fail("mobile_runner_system_root_untrusted");
  }
  const exe = path.win32.join(systemRoot, "System32", "whoami.exe");
  const output = await exec(exe, ["/groups", "/fo", "csv", "/nh"], {
    windowsHide: true, timeout: 5000, maxBuffer: 131072
  });
  return output.stdout;
}

// SOURCE-ONLY launcher: no startup tasks, no Cloudflare changes, no automatic GPU load.
// Call only after a future signed installer has provisioned a private owner-only key.
export async function launchMobilePanel({
  platform = process.platform, arch = process.arch,
  localAppData = process.env.LOCALAPPDATA, groups = windowsGroups,
  inspect = lstat, read = readFile, engine = createSc117StrataEngine,
  startOrigin = startMobileChatOrigin
} = {}) {
  if (typeof localAppData !== "string" || !path.win32.isAbsolute(localAppData)) {
    fail("mobile_runner_original_user_required");
  }
  const tokenGroups = await groups();
  validateMobileUser({ platform, arch, localAppData, groups: tokenGroups });
  const sharedKey = await readMobileKey(localAppData, { inspect, read });
  const lifecycle = createSc117ManualLifecycle({ engine: engine() });
  // The engine does not start until an authenticated, explicit /api/load request.
  const panel = await startOrigin({ lifecycle, sharedKey, port: 18767 });
  return { panel, lifecycle };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  launchMobilePanel().then(({ panel, lifecycle }) => {
    process.stdout.write("KTK_MOBILE_PANEL_READY\n");
    let stopping = false;
    const shutDown = async () => {
      if (stopping) return;
      stopping = true;
      try {
        if (lifecycle.canUnload()) await lifecycle.unload({ ownerApproved: true });
        if (!await panel.close()) throw Error("mobile_runner_close_unconfirmed");
      } catch {
        process.stderr.write("KTK_MOBILE_PANEL_STOP_UNCONFIRMED\n");
        process.exitCode = 1;
      }
    };
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void shutDown(); });
  }, error => {
    const code = typeof error?.code === "string" && /^mobile_runner_[a-z_]{1,80}$/.test(error.code)
      ? error.code : "mobile_runner_start_failed";
    process.stderr.write(code + "\n");
    process.exitCode = 1;
  });
}
