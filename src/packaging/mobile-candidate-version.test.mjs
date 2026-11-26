import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const read = async p => readFile(new URL(p, root), "utf8");
const version = "0.18.69";
const older = "0.18.68";

test("KTK 0.18.69 is a distinct staged candidate, not an in-place 0.18.68 overwrite", async () => {
  const lock = JSON.parse(await read("config/windows-package.lock.json"));
  const installer = await read("config/KTK-Setup.iss");
  const ci = await read(".github/workflows/windows-package.yml");
  assert.equal(lock.package_version, version);
  assert.match(installer, /^AppVersion=0\.18\.69$/m);
  assert.match(installer, /^OutputBaseFilename=KTK-Qwen-MCP-Setup-0\.18\.69-TEST-UNSIGNED$/m);
  assert.match(ci, /KTK-Windows-MCP-0\.18\.69-win-x64\.zip/);
  assert.match(ci, /-Version '0\.18\.69' -CheckOnly/);
  assert.ok(!ci.includes("KTK-Windows-MCP-0.18.68-win-x64.zip"));
  assert.match(ci, /Save Windows staged candidate \(not production-ready\)/);
});

test("0.18.69 update gates are explicit and preserve historical 0.18.68", async () => {
  for (const name of ["scripts/Apply-KTKUnifiedRelease.ps1", "scripts/Sync-KTKUserRunner.ps1"]) {
    const content = await read(name);
    assert.ok(content.includes("'" + version + "'"), name + " missing new version");
    assert.ok(content.includes("'" + older + "'"), name + " must retain rollback-era version");
  }
  const script = await read("scripts/Upgrade-KTKUpdaterOnce.ps1");
  assert.match(script, /'0\.18\.69'\) \{ 'KTKQwenUpdaterUpgradeOnce069' \}/);
  assert.match(script, /'0\.18\.68'\) \{ 'KTKQwenUpdaterUpgradeOnce068' \}/);
});

test("mobile transport in candidate remains offline, non-autostart and without private keys", async () => {
  const packaging = await read("src/packaging/windows-package.mjs");
  assert.match(packaging, /src\/windows\/mobile-chat-origin\.mjs/);
  assert.match(packaging, /src\/windows\/mobile-panel\/launcher\.mjs/);
  assert.match(packaging, /scripts\/Provision-KTKMobileKey\.ps1/);
  const launcher = await read("scripts/Start-KTKMobileChat.cmd");
  assert.match(packaging, /scripts\/Start-KTKMobileChat\.cmd/);
  assert.match(launcher, /runtime\\mobile-panel\\launcher\.mjs/);
  assert.doesNotMatch(launcher, /schtasks|sc\.exe|cloudflared|start-service|powershell.*-Create/i);

  const source = await read("scripts/Provision-KTKMobileKey.ps1");
  assert.match(source, /-not \$Create/);
  assert.doesNotMatch(source, /Start-Service|Register-ScheduledTask|wrangler deploy/i);
  const config = JSON.parse(await read("config/wrangler-mobile.example.json"));
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
});
