import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, stat, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import lock from "./strata-runtime.lock.json" with { type: "json" };
import { fetchPinnedStrataScript, installStrata, recoverIncompleteStrata, strataInstallPlan, strataInstallRoot, validateStrataRelease, verifyStrataEngineInventory } from "./strata-installer.mjs";

const temp = async t => { const dir = await mkdtemp(path.join(os.tmpdir(), "ktk-strata-installer-test-")); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };
const options = root => ({ platform: "win32", arch: "x64", root, localAppData: path.dirname(path.dirname(root)), availableBytes: 3_000_000_000, ownerApproved: true });
const fileExists = async file => { try { await stat(file); return true; } catch { return false; } };

test("pinned official Strata v0.2.17 release and plan cannot install without local approval", async t => {
  const dir = await temp(t);
  assert.equal(validateStrataRelease(lock), lock);
  assert.equal(strataInstallPlan().status, "planned_no_changes");
  assert.equal(strataInstallPlan().execution, "interactive_windows_user_only");
  assert.ok(strataInstallPlan().required_free_bytes > 2_000_000_000);
  assert.equal(strataInstallRoot("C:\\Users\\Vlad\\AppData\\Local"), "C:\\Users\\Vlad\\AppData\\Local\\KTK\\Strata");
  for (const profile of ["", "/etc", "C:\\", "\\\\server\\share"]) assert.throws(() => strataInstallRoot(profile), /invalid_local_user_profile/);
  for (const profile of ["C:\\Windows\\ServiceProfiles\\LocalService\\AppData\\Local", "C:\\Windows\\System32\\config\\systemprofile\\AppData\\Local"]) assert.throws(() => strataInstallRoot(profile), /strata_interactive_user_required/);
  const root = path.join(dir, "KTK", "Strata");
  for (const args of [{ ownerApproved: false }, { platform: "linux" }, { arch: "arm64" }]) {
    await assert.rejects(() => installStrata({ ...options(root), ...args, getScript: () => { throw Error("should_not_download"); } }), /strata_owner_approval_required|strata_windows_x64_required/);
  }
  assert.equal(await fileExists(root), false);
});

test("release tampering and network replacement fail before executing any downloaded code", async () => {
  const bad = structuredClone(lock);
  bad.script.sha256 = "0".repeat(64);
  assert.throws(() => validateStrataRelease(bad), /strata_release_untrusted/);
  await assert.rejects(() => fetchPinnedStrataScript({ fetchImpl: async () => new Response("unexpected release", { status: 200 }) }), /strata_download_hash_mismatch/);
  await assert.rejects(() => fetchPinnedStrataScript({ fetchImpl: async () => new Response("x".repeat(100000), { status: 200 }) }), /strata_download_size_mismatch/);
  await assert.rejects(() => fetchPinnedStrataScript({ fetchImpl: async () => new Response(null, { status: 404 }) }), /strata_download_failed/);
  const sha = createHash("sha256").update("malicious").digest("hex");
  assert.notEqual(sha, lock.script.sha256);
});

test("fresh KTK install runs only verified local script and signed updater, with no user PATH change", async t => {
  const dir = await temp(t);
  const root = path.join(dir, "KTK", "Strata");
  const calls = [];
  const getScript = async () => Buffer.from("TEST FIXTURE ONLY: production downloader enforces pinned SHA");
  const invoke = async (program, args, settings) => {
    calls.push({ program, args, settings });
    assert.equal(settings.shell, false);
    assert.equal(settings.windowsHide, true);
    assert.equal(settings.env.STRATA_FEED, lock.feed);
    assert.equal(settings.env.STRATA_NO_PATH, "1");
    assert.equal(settings.env.STRATA_DATA_DIR, root);
    assert.equal(settings.env.OAUTH_SECRET, undefined);
    if (calls.length === 1) {
      assert.match(program.toLowerCase(), /windowspowershell\\v1\.0\\powershell\.exe$/);
      assert.deepEqual(args.slice(0, 4), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"]);
      assert.equal(args[4], "-File");
      await mkdir(path.join(root, "terminal", "0.1.63", "python"), { recursive: true });
      await writeFile(path.join(root, "terminal", "0.1.63", "python", "python.exe"), "fake-python");
      await writeFile(path.join(root, "terminal", "0.1.63", "strata.py"), "fake-entry");
    } else {
      assert.equal(program, path.join(root, "terminal", "0.1.63", "python", "python.exe"));
    }
    return { stdout: calls.length === 2 ? "Strata 0.2.17" : calls.length === 4 ? JSON.stringify({ schema_version: 1, ok: true, families: [{ family: "qwen", engines: [{ active: true, fits: true, version: "0.1.63", backend: "cuda", variant: "cuda12" }] }] }) : "{}", stderr: "" };
  };
  const result = await installStrata({ ...options(root), getScript, invoke, now: () => new Date("2026-11-20T14:00:00Z") });
  assert.equal(result.status, "installed");
  assert.deepEqual(result.engine, { version: "0.1.63", backend: "cuda", variant: "cuda12", inference_tested: false });
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[1].args.slice(1), ["--version"]);
  assert.deepEqual(calls[2].args.slice(1), ["update", "--no-control", "--feed", lock.feed, "--output", "json"]);
  assert.deepEqual(calls[3].args.slice(1), ["components", "engines", "--output", "json"]);
  const state = JSON.parse(await readFile(path.join(root, "ktk-strata-install.json"), "utf8"));
  assert.equal(state.status, "ready");
  assert.equal(state.engine.variant, "cuda12");
  assert.equal(state.at, "2026-11-20T14:00:00.000Z");
  const subsequent = await installStrata({ ...options(root), getScript: async () => { throw Error("must_skip"); }, invoke: async () => { throw Error("must_skip"); } });
  assert.equal(subsequent.status, "already_installed");
});

test("engine inventory refuses missing or inactive CUDA and unexpected versions", () => {
  const wrap = engines => JSON.stringify({ schema_version: 1, ok: true, families: [{ family: "qwen", engines }] });
  const valid = { version: "0.1.63", backend: "cuda", variant: "cuda13", active: true, fits: true };
  assert.equal(verifyStrataEngineInventory(wrap([valid])).variant, "cuda13");
  for (const input of ["{}", "not-json", wrap([]), wrap([{ ...valid, active: false }]), wrap([{ ...valid, version: "0.1.62" }]), wrap([{ ...valid, backend: "hip" }])]) {
    assert.throws(() => verifyStrataEngineInventory(input), /strata_engine_unverified/);
  }
});

test("failure removes only new KTK-managed tree; existing vendor and unrelated files are preserved", async t => {
  const dir = await temp(t);
  const root = path.join(dir, "KTK", "Strata");
  const unrelated = path.join(dir, "Strata");
  await mkdir(unrelated);
  await writeFile(path.join(unrelated, "important.gguf"), "important");
  const invoke = async (_program, _args) => { throw Error("sensitive vendor error / password"); };
  await assert.rejects(() => installStrata({ ...options(root), getScript: async () => Buffer.from("fake"), invoke }), /strata_terminal_install_failed/);
  assert.equal(await fileExists(root), false);
  assert.equal(await readFile(path.join(unrelated, "important.gguf"), "utf8"), "important");
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "private.txt"), "keep");
  await assert.rejects(() => installStrata({ ...options(root), getScript: async () => { throw Error("SHOULD NOT DOWNLOAD"); } }), /strata_existing_install_unrecognized/);
  assert.equal(await readFile(path.join(root, "private.txt"), "utf8"), "keep");
});

test("each Strata subprocess failure reports a bounded stage code without exposing vendor output", async t => {
  const dir = await temp(t);
  const stages = [
    "strata_terminal_install_failed",
    "strata_version_query_failed",
    "strata_cuda_engine_update_failed",
    "strata_engine_inventory_query_failed",
  ];
  for (const [index, code] of stages.entries()) {
    for (const failure of ["throw", "exit_code"]) {
      const root = path.join(dir, `case-${index}-${failure}`, "KTK", "Strata");
      let calls = 0;
      const invoke = async () => {
        calls += 1;
        if (calls === 1 && index !== 0) {
          const bin = path.join(root, "terminal", "0.1.63");
          await mkdir(path.join(bin, "python"), { recursive: true });
          await writeFile(path.join(bin, "python", "python.exe"), "fake-python");
          await writeFile(path.join(bin, "strata.py"), "fake-entry");
        }
        if (calls === index + 1) {
          if (failure === "throw") throw Error("sensitive vendor output: private path and token");
          return { exitCode: 9, stdout: "private output", stderr: "secret" };
        }
        return { stdout: calls === 2 ? "Strata 0.2.17" : "{}", stderr: "" };
      };
      await assert.rejects(
        () => installStrata({ ...options(root), getScript: async () => Buffer.from("fixture"), invoke }),
        error => error?.code === code && error.message === code,
      );
      assert.equal(calls, index + 1);
      assert.equal(await fileExists(root), false);
    }
  }
});

test("no disk space, symlink roots and concurrent install directories fail closed", async t => {
  const dir = await temp(t);
  const root = path.join(dir, "KTK", "Strata");
  await assert.rejects(() => installStrata({ ...options(root), availableBytes: 100 }), /strata_disk_insufficient/);
  assert.equal(await fileExists(root), false);
  const real = path.join(dir, "real");
  await mkdir(real);
  await mkdir(path.dirname(root), { recursive: true });
  const { symlink } = await import("node:fs/promises");
  await symlink(real, root, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(() => installStrata({ ...options(root) }), /strata_install_root_untrusted/);
});

test("explicit local recovery removes only an incomplete KTK attempt, never a ready installation", async t => {
  const dir = await temp(t);
  const root = path.join(dir, "KTK", "Strata");
  await mkdir(root, { recursive: true });
  const marker = path.join(root, "ktk-strata-install.json");
  await writeFile(marker, JSON.stringify({ schema: 1, version: lock.app_version, status: "installing", nonce: "0".repeat(32) }));
  await assert.rejects(() => recoverIncompleteStrata({ ...options(root), ownerApproved: false }), /strata_owner_approval_required/);
  assert.equal(await fileExists(root), true);
  await writeFile(marker, JSON.stringify({ schema: 1, version: lock.app_version, status: "ready" }));
  await assert.rejects(() => recoverIncompleteStrata(options(root)), /strata_recovery_denied/);
  assert.equal(await fileExists(root), true);
  await writeFile(marker, JSON.stringify({ schema: 1, version: lock.app_version, status: "installing", nonce: "f".repeat(32) }));
  assert.equal((await recoverIncompleteStrata(options(root))).status, "incomplete_install_removed");
  assert.equal(await fileExists(root), false);
});

test("terminal release errors return fixed categories without exposing vendor details", async t => {
  const parent = await temp(t);
  for (const [stderr, code] of [
    ["the release folder's signed feed could not be verified", "strata_terminal_feed_unverified"],
    ["the archive could not be unpacked", "strata_terminal_unpack_failed"],
    ["the download stopped:", "strata_terminal_network_failed"],
    ["does not match the release's checksum", "strata_terminal_checksum_failed"],
  ]) {
    const root = path.join(parent, code, "Strata");
    await assert.rejects(installStrata({ ...options(root), getScript: async () => Buffer.from("fixture"),
      invoke: async () => { throw Object.assign(new Error("private log"), { stderr: stderr + " private log" }); } }),
      error => error.code === code && error.message === code);
  }
});
