import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWindowsToolRegistry, runPowerShellQuery } from "./windows-tools.mjs";
import { listenWindowsMcp } from "./mcp-server.mjs";

test("read-only allowlist has stable schemas; no arbitrary command, script, write or service control", () => {
  const tools = createWindowsToolRegistry();
  assert.deepEqual(tools.list().map(item => item.name), ["system_info", "system_monitor", "process_list", "service_status", "app_status", "admin_status", "pc_preflight", "storage_check", "runtime_check", "installation_plan", "pc_full_audit", "pc_gpu_audit", "pc_storage_audit", "pc_memory_audit", "pc_install_diagnostics", "pc_readiness_report", "pc_performance_advice", "mobile_setup_status"]);
  assert.equal(tools.has("powershell"), false);
  assert.equal(tools.has("file_read"), false); // default-deny until installer configures roots
  for (const name of ["system_info", "system_monitor", "process_list", "service_status", "app_status", "admin_status", "pc_preflight", "storage_check", "runtime_check", "installation_plan", "pc_full_audit", "pc_gpu_audit", "pc_storage_audit", "pc_memory_audit", "pc_install_diagnostics", "pc_readiness_report", "pc_performance_advice", "mobile_setup_status"]) {
    const definition = tools.list().find(item => item.name === name);
    assert.equal(definition.annotations.readOnlyHint, true);
    assert.equal(definition.inputSchema.additionalProperties, false);
  }
  const copy = tools.list();
  copy[0].name = "hijacked";
  assert.equal(tools.list()[0].name, "system_info");
});

test("configured gateway exposes only pinned update operations, never arbitrary commands", async () => {
  const calls = [];
  const registry = createWindowsToolRegistry({ updaterKey: "test-key", updater: async (action, args) => {
    calls.push({ action, args }); return { status: "ok" };
  } });
  assert.equal(registry.has("update_status"), true);
  assert.equal(registry.has("update_apply"), true);
  assert.equal(registry.has("update_resume"), true);
  assert.deepEqual(await registry.call("update_resume", {}), { status: "ok" });
  assert.deepEqual(await registry.call("update_status", {}), { status: "ok" });
  assert.deepEqual(calls.map(call => call.action), ["resume", "status"]);
  await assert.rejects(() => registry.call("update_resume", { command: "cmd.exe" }), /invalid_arguments/);
  await assert.rejects(() => registry.call("update_apply", { version: "0.18.7" }), /invalid_update_offer/);
});

test("all PowerShell tool arguments are validated and mapped to static query kinds", async () => {
  const calls = [];
  const tools = createWindowsToolRegistry({ runWindowsQuery: async (name, args) => { calls.push({ name, args }); return { ok: true }; } });
  for (const [name, args] of [
    ["system_info", {}],
    ["process_list", {}],
    ["process_list", { name: "chrome", limit: 25 }],
    ["service_status", { name: "WinDefend" }],
    ["app_status", { name: "steam" }],
  ]) assert.deepEqual(await tools.call(name, args), { ok: true });
  assert.deepEqual(calls[0], { name: "system_info", args: {} });
  assert.deepEqual(calls[1], { name: "process_list", args: { name: null, limit: 20 } });
  assert.deepEqual(calls[2], { name: "process_list", args: { name: "chrome", limit: 25 } });
  assert.equal(calls.length, 5);
});

test("injection, wildcard, arbitrary args and resource-abuse inputs fail before PowerShell", async () => {
  let called = 0;
  const tools = createWindowsToolRegistry({ runWindowsQuery: async () => { called++; return {}; } });
  const bad = [
    ["system_info", { command: "whoami" }],
    ["system_monitor", { command: "Get-Process" }],
    ["system_monitor", { interval: 1 }],
    ["pc_preflight", { command: "whoami" }],
    ["storage_check", { volume: "C:" }],
    ["runtime_check", { script: "curl" }],
    ["pc_full_audit", { command: "whoami" }],
    ["pc_gpu_audit", { driver: "latest" }],
    ["pc_storage_audit", { drive: "D:" }],
    ["pc_memory_audit", { clear: true }],
    ["pc_install_diagnostics", { repair: true }],
    ["pc_readiness_report", { install: true }],
    ["pc_performance_advice", { clear_ram: true }],
    ["installation_plan", { install: true }],
    ["process_list", { limit: 0 }],
    ["process_list", { limit: 5000 }],
    ["process_list", { name: "*" }],
    ["process_list", { name: "chrome; Stop-Service WinDefend" }],
    ["process_list", { name: "$(Remove-Item C:\\)" }],
    ["process_list", { name: "chrome", command: "whoami" }],
    ["service_status", { name: "Spooler | Out-File C:\\tmp" }],
    ["app_status", { name: "steam`whoami" }],
    ["service_status", {}],
    ["app_status", { name: "" }],
    ["process_list", null],
    ["powershell", { command: "echo pwnd" }],
  ];
  for (const [name, args] of bad) await assert.rejects(() => tools.call(name, args));
  assert.equal(called, 0);
});

test("PowerShell uses static -EncodedCommand, isolated environment, no shell and bounded resources", async () => {
  const payload = "WinDefend";
  const captures = [];
  const result = await runPowerShellQuery("service_status", { name: payload }, {
    platform: "win32",
    invoke: async (file, argv, options) => {
      captures.push({ file, argv, options });
      return { stdout: '[{"name":"WinDefend","status":"Running"}]\r\n', stderr: "" };
    },
  });
  assert.deepEqual(result, [{ name: "WinDefend", status: "Running" }]);
  const { file, argv, options } = captures[0];
  assert.match(file.toLowerCase(), /windows\\system32\\windowspowershell\\v1\.0\\powershell\.exe$/);
  assert.deepEqual(argv.slice(0, 3), ["-NoProfile", "-NonInteractive", "-NoLogo"]);
  assert.equal(argv[3], "-EncodedCommand");
  const script = Buffer.from(argv[4], "base64").toString("utf16le");
  assert.match(script, /Get-Service/);
  assert.equal(script.includes(payload), false);
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.equal(options.timeout, 8000);
  assert.equal(options.maxBuffer, 40960);
  assert.deepEqual(JSON.parse(Buffer.from(options.env.QWEN_MCP_ARGS_B64, "base64").toString("utf8")), { name: payload });
  for (const key of Object.keys(options.env)) assert.ok(["SystemRoot", "WINDIR", "PSModulePath", "COMPUTERNAME", "QWEN_MCP_ARGS_B64", "ProgramFiles", "ProgramData", "PATH"].includes(key));
});

test("PowerShell failure and malformed output do not disclose stderr or command", async () => {
  await assert.rejects(() => runPowerShellQuery("process_list", { limit: 1 }, { platform: "linux" }), /windows_unavailable/);
  await assert.rejects(() => runPowerShellQuery("bogus", {}, { platform: "win32" }), /unknown_tool/);
  await assert.rejects(() => runPowerShellQuery("process_list", {}, { platform: "win32", invoke: async () => { throw Error("super-secret stderr"); } }), /powershell_unavailable/);
  await assert.rejects(() => runPowerShellQuery("process_list", {}, { platform: "win32", invoke: async () => ({ stdout: "not JSON" }) }), /powershell_unavailable/);
});

test("LocalService event diagnostics are read-only, bounded and independently normalized", async () => {
  let source = "";
  await runPowerShellQuery("pc_user_task_status", {}, { platform: "win32",
    invoke: async (_exe, args, options) => {
      source = Buffer.from(args[4], "base64").toString("utf16le");
      assert.equal(options.timeout, 9000);
      assert.equal(options.shell, false);
      return { stdout: JSON.stringify({ user_task_status: "not_found", task_event_state: "none" }) };
    },
  });
  assert.match(source, /Microsoft-Windows-TaskScheduler\/Operational/);
  assert.match(source, /Get-WinEvent -FilterHashtable/);
  assert.match(source, /TaskName/);
  assert.doesNotMatch(source, /Write-Output.*Get-WinEvent/);
  const registry = createWindowsToolRegistry({ runWindowsQuery: async name => name === "pc_user_task_status" ?
    { user_task_status: "not_found", task_event_state: "found", task_event_id: 203,
      task_event_utc: "2026-11-21T18:29:00.0000000Z", task_event_result: 2147942402,
      message: "PRIVATE_TASK_HISTORY" } :
    { pending_reboot: false, services: [] } });
  const result = await registry.call("pc_install_diagnostics", {});
  assert.equal(result.task_event_id, 203);
  assert.equal(result.task_event_result, 2147942402);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TASK_HISTORY/);
});

test("MCP reads only the fixed KTK SYSTEM task receipt and sanitizes all fields", async () => {
  let source = "";
  await runPowerShellQuery("pc_install_diagnostics", {}, { platform: "win32",
    invoke: async (_exe, args) => {
      source = Buffer.from(args[4], "base64").toString("utf16le");
      return { stdout: JSON.stringify({ pending_reboot: false, services: [] }) };
    } });
  assert.match(source, /KTK\\Updater\\public\\user-task-diagnostic\.json/);
  assert.match(source, /KTK\\Updater\\public\\updater-upgrade\.json/);
  assert.match(source, /KTK\\Updater\\public\\updater-upgrade-registration\.json/);
  assert.match(source, /Test-KTKFixedUpgradeReceipt/);
  assert.match(source, /ReparsePoint/);
  assert.match(source, /local_ai=\$receipt\.local_ai/);
  let oneShotScript = "";
  await runPowerShellQuery("pc_oneshot_task_status", {}, { platform: "win32", invoke: async (_exe, args, options) => {
    oneShotScript = Buffer.from(args[4], "base64").toString("utf16le");
    assert.equal(options.timeout, 9000);
    return { stdout: JSON.stringify({ state: "not_found" }) };
  } });
  assert.match(oneShotScript, /KTKQwenUpdaterUpgradeOnce040/);
  assert.match(oneShotScript, /Get-ScheduledTaskInfo -TaskName 'KTKQwenUpdaterUpgradeOnce040'/);
  const tools = createWindowsToolRegistry({ runWindowsQuery: async name => name === "pc_user_task_status" ?
    { user_task_status: "not_found", task_event_state: "unavailable" } :
    name === "pc_oneshot_task_status" ? { state: "not_found", last_result: 1, secret: "PRIVATE_FILE" } :
    { pending_reboot: false, services: [], system_task_diagnostic: {
      version: "0.18.32", at: "2026-11-21T19:00:00.0000000Z", task_check: "observed",
      task_state: "Ready", task_binary_present: true, task_entry_present: false,
      task_events: "none", local_ai: { state: "observed", status: "failed",
        at: "2026-11-21T19:03:00.000Z", phase: "repairable", code: "local_ai_user_file_missing",
        file: "C:\\PRIVATE_LOCAL_PATH" }, message: "PRIVATE_FILE C:\\private" },
      updater_upgrade: { version: "0.18.34", status: "upgraded", at: "2026-11-21T20:10:00.000Z", file: "PRIVATE_FILE" },
      updater_upgrade_registration: { version: "0.18.35", status: "scheduled", at: "2026-11-21T20:09:00.000Z", file: "PRIVATE_FILE" },
      updater_receipt_probe: { registration: "missing", completion: "missing", private: "PRIVATE_FILE" } } });
  const result = await tools.call("pc_install_diagnostics", {});
  assert.equal(result.system_task_diagnostic.task_entry_present, false);
  assert.equal(result.system_task_diagnostic.task_events, "none");
  assert.equal(result.system_task_diagnostic.task_event_id, null);
  assert.equal(result.system_task_diagnostic.local_ai.code, "local_ai_user_file_missing");
  assert.equal(result.updater_upgrade.status, "upgraded");
  assert.equal(result.updater_upgrade_registration.status, "scheduled");
  assert.equal(result.updater_receipt_probe.registration, "missing");
  assert.equal(result.updater_oneshot_task.state, "not_found");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FILE|private|PRIVATE_LOCAL_PATH/);
  const blocked = createWindowsToolRegistry({ runWindowsQuery: async name => {
    if (name === "pc_oneshot_task_status") throw Error("scheduled_task_rpc_timeout");
    if (name === "pc_user_task_status") return { user_task_status: "unknown" };
    return { pending_reboot: false, services: [], updater_receipt_probe: { registration: "missing", completion: "missing" } };
  } });
  const fallback = await blocked.call("pc_install_diagnostics", {});
  assert.equal(fallback.updater_oneshot_task.state, "unavailable");
  assert.equal(fallback.updater_receipt_probe.registration, "missing");
});

async function tempRoots(t) {
  const base = await mkdtemp(path.join(os.tmpdir(), "qwen-mcp-allowlist-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  await mkdir(allowed);
  await mkdir(outside);
  return { base, allowed, outside };
}

test("file_read grants only explicit roots, uses canonical paths and limits output", async t => {
  const { allowed, outside } = await tempRoots(t);
  const inside = path.join(allowed, "report.log");
  const denied = path.join(outside, "private.log");
  await writeFile(inside, "Line 1\nLine 2\n", "utf8");
  await writeFile(denied, "NEVER EXPOSE", "utf8");
  const tools = createWindowsToolRegistry({ allowedFileRoots: [allowed] });
  assert.equal(tools.has("file_read"), true);
  assert.deepEqual(await tools.call("file_read", { path: inside }), { path: inside, content: "Line 1\nLine 2\n" });
  await assert.rejects(() => tools.call("file_read", { path: denied }), /file_denied/);
  await assert.rejects(() => tools.call("file_read", { path: path.join(allowed, "..", "outside", "private.log") }), /file_denied/);
  await symlink(denied, path.join(allowed, "alias.log"));
  await assert.rejects(() => tools.call("file_read", { path: path.join(allowed, "alias.log") }), /file_denied/);
  await writeFile(path.join(allowed, ".env"), "API_KEY=secret");
  await assert.rejects(() => tools.call("file_read", { path: path.join(allowed, ".env") }), /file_denied/);
  await writeFile(path.join(allowed, "client.key"), "private key");
  await assert.rejects(() => tools.call("file_read", { path: path.join(allowed, "client.key") }), /file_denied/);
  const large = path.join(allowed, "large.log");
  await writeFile(large, "x".repeat(32769));
  await assert.rejects(() => tools.call("file_read", { path: large }), /file_denied/);
});

test("file_read never advertises access without roots and rejects relative/malformed paths", async t => {
  const { allowed } = await tempRoots(t);
  assert.throws(() => createWindowsToolRegistry({ allowedFileRoots: ["relative/path"] }), /invalid_file_roots/);
  const tools = createWindowsToolRegistry({ allowedFileRoots: [allowed] });
  for (const filepath of ["report.log", "", "../secret.log", "x\0y.log", "x".repeat(1100)]) {
    await assert.rejects(() => tools.call("file_read", { path: filepath }));
  }
  await assert.rejects(() => tools.call("file_read", { path: "/some/log", extra: "x" }), /invalid_arguments/);
});

test("MCP tool call returns structured data and safely redacted failures", async t => {
  const reg = createWindowsToolRegistry({ runWindowsQuery: async (name) => name === "system_info" ? { os: "Windows 10", cores: 16 } : Promise.reject(Error("SECRET-STDERR")) });
  const server = await listenWindowsMcp({ port: 0, originVerifier: () => true, toolRegistry: reg });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); });
  const root = `http://127.0.0.1:${server.address().port}`;
  const post = (name, args = {}) => fetch(root + "/mcp", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": name },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {},
    } } }),
  });
  const good = await post("system_info");
  assert.equal(good.status, 200);
  const result = (await good.json()).result;
  assert.deepEqual(JSON.parse(result.content[0].text), { os: "Windows 10", cores: 16 });
  assert.equal(result.isError, false);
  const bad = await post("service_status", { name: "WinDefend" });
  assert.equal(bad.status, 200);
  const failed = (await bad.json()).result;
  assert.equal(failed.isError, true);
  assert.doesNotMatch(JSON.stringify(failed), /SECRET-STDERR/);
  const injected = await post("service_status", { name: "name;whoami" });
  assert.equal(injected.status, 400);
  assert.equal((await injected.json()).error.code, -32602);
  const forbidden = await post("powershell", { command: "Get-Process" });
  assert.equal(forbidden.status, 400);
  assert.equal((await forbidden.json()).error.code, -32602);
});

test("mobile setup status is a fixed read-only query with bounded non-secret observations", async () => {
  let calls = 0;
  const tools = createWindowsToolRegistry({ runWindowsQuery: async (name, args) => {
    calls++;
    assert.equal(name, "mobile_setup_status");
    assert.deepEqual(args, {});
    return { package_files_present: true, task_state: "Running", task_configuration_matches: true,
      task_last_result: 0, port_state: "loopback_listening", key: "SECRET", command_line: "PRIVATE" };
  } });
  assert.deepEqual(await tools.call("mobile_setup_status", {}), { status: "observed",
    package_files_present: true, task_state: "Running", task_configuration_matches: true,
    task_last_result: 0, port_state: "loopback_listening", original_user_key: "not_checked",
    package_integrity: "not_checked", listener_identity: "not_checked", inference: "not_checked" });
  for (const args of [{ command: "whoami" }, { path: "C:/Users" }, { start: true }, { port: 18765 }]) {
    await assert.rejects(() => tools.call("mobile_setup_status", args), /invalid_arguments/);
  }
  assert.equal(calls, 1);
  const unknown = createWindowsToolRegistry({ runWindowsQuery: async () => { throw Error("PRIVATE"); } });
  const result = await unknown.call("mobile_setup_status", {});
  assert.equal(result.status, "unavailable");
  assert.equal(result.task_state, "unavailable");
  assert.equal(result.port_state, "unavailable");
  assert.equal(result.package_files_present, null);
  assert.equal(result.original_user_key, "not_checked");
});
test("mobile setup uses only fixed PowerShell observations and never a provisioning call", async () => {
  await runPowerShellQuery("mobile_setup_status", {}, { platform: "win32",
    invoke: async (_exe, args, options) => {
      const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
      assert.match(script, /Get-ScheduledTask -TaskName 'KTKQwenMobilePanel'/);
      assert.match(script, /LocalPort -eq 18767/);
      assert.doesNotMatch(script, /Start-ScheduledTask|Register-ScheduledTask|Set-Acl|Invoke-RestMethod|ReadAllText|mobile-origin\.key/);
      assert.deepEqual(JSON.parse(Buffer.from(options.env.QWEN_MCP_ARGS_B64, "base64").toString("utf8")), {});
      return { stdout: "{}" };
    } });
});

test("mobile setup tools use only fixed updater routes and strict schemas", async () => {
  const calls = [];
  const registry = createWindowsToolRegistry({ updaterKey: "test-key", updater: async (action, args) => { calls.push({ action, args }); return { ok: true }; } });
  const id = "a".repeat(32), args = { plan_id: id, confirmation: "CONFIRM KTK MOBILE SETUP " + id };
  for (const name of ["mobile_setup_prepare","mobile_setup_run","mobile_setup_job_status"]) assert.equal(registry.has(name), true);
  await registry.call("mobile_setup_prepare", { operation: "inspect_key" });
  await registry.call("mobile_setup_run", args);
  await registry.call("mobile_setup_job_status", {});
  assert.deepEqual(calls, [{ action: "mobile_setup_preview", args: { operation: "inspect_key" } }, { action: "mobile_setup_run", args }, { action: "mobile_job_status", args: {} }]);
  await assert.rejects(registry.call("mobile_setup_prepare", { operation: "sync_key", token: "secret" }), /invalid_operation/);
  await assert.rejects(registry.call("mobile_setup_run", { ...args, command: "whoami" }), /confirmation_required/);
  await assert.rejects(registry.call("mobile_setup_job_status", { path: "C:/Users" }), /invalid_arguments/);
  assert.equal(calls.length, 3);
});
