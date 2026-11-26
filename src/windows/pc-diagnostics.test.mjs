import test from "node:test";
import assert from "node:assert/strict";
import { createWindowsToolRegistry, runPowerShellQuery } from "./windows-tools.mjs";
import { normalizePcFullAudit, normalizePcGpuAudit, normalizePcStorageAudit, normalizePcMemoryAudit,
  normalizePcInstallDiagnostics, buildPcReadinessReport, buildPcPerformanceRecommendations } from "./pc-diagnostics.mjs";

const GIB = 1024 ** 3;
const gpuRaw = { status: "ok", gpus: [{ index: 0, name: "NVIDIA GeForce RTX 3090 Ti", driver_version: "576.52",
  vram_total_bytes: 24 * GIB, vram_used_bytes: 2 * GIB, temperature_c: 59, utilization_percent: 10 }] };
const raw = {
  pc_full_audit: { os: "Microsoft Windows 11 Pro", os_version: "10.0.26100", os_build: "26100", architecture: "64-bit",
    processor: "Intel Core i9-12900K", cores: 16, threads: 24, ram_total_bytes: 64 * GIB, ram_installed_bytes: 64 * GIB, ram_free_bytes: 45 * GIB,
    committed_bytes: 26 * GIB, commit_limit_bytes: 100 * GIB, pagefiles: [{ allocated_mb: 8192, used_mb: 1024 }],
    pending_reboot: false, pending_reboot_sources: [], session_zero: true, admin_token: false },
  pc_gpu_audit: { display_drivers: [{ name: "NVIDIA GeForce RTX 3090 Ti", driver_version: "32.0.15", signed: null }] },
  pc_storage_audit: { volumes: [
    { drive: "C:", total_bytes: 500 * GIB, free_bytes: 40 * GIB, filesystem: "NTFS", mapping_verified: true,
      disk_number: 0, bus_type: "SATA", media_type: null, disk_health: "Healthy" },
    { drive: "D:", total_bytes: 1000 * GIB, free_bytes: 290 * GIB, filesystem: "NTFS", mapping_verified: true,
      disk_number: 1, bus_type: "NVMe", media_type: null, disk_health: "Healthy" },
  ] },
  pc_memory_audit: { ram_total_bytes: 64 * GIB, ram_free_bytes: 45 * GIB,
    committed_bytes: 26 * GIB, commit_limit_bytes: 100 * GIB,
    processes: [{ name: "chrome", pid: 112, working_set_bytes: 1024 ** 3 }, { name: "code", pid: 113, working_set_bytes: 512 * 1024 ** 2 }] },
  pc_install_diagnostics: { pending_reboot: false, pending_reboot_sources: [], services: [
    { name: "KTKQwenMCP", status: "Running", start_type: "Automatic" },
    { name: "not-a-KTK-service", status: "Running", start_type: "Automatic" },
  ], user_task_status: "Ready", mcp_directory_exists: true, cuda_driver_dll_present: true,
  strata_processes: [{ name: "strata", pid: 348 }, { name: "chrome", pid: 349 }],
  updater_status: { status: "updated", version: "0.18.16", code: null } },
};
const normalize = () => ({
  full: normalizePcFullAudit(raw.pc_full_audit), gpu: normalizePcGpuAudit(raw.pc_gpu_audit, gpuRaw),
  storage: normalizePcStorageAudit(raw.pc_storage_audit), memory: normalizePcMemoryAudit(raw.pc_memory_audit, gpuRaw),
  install: normalizePcInstallDiagnostics(raw.pc_install_diagnostics),
});

test("Windows 11 PC audit reports recorded hardware, pagefile and execution context without claiming AVX2/CUDA", () => {
  const { full, gpu, storage, memory, install } = normalize();
  assert.equal(full.os.windows_11, true);
  assert.equal(full.os.build, 26100);
  assert.equal(full.ram.free_bytes, 45 * GIB);
  assert.equal(full.ram.installed_bytes, 64 * GIB);
  assert.equal(full.pagefiles[0].allocated_bytes, 8 * GIB);
  assert.equal(full.cpu.avx2, "not_tested");
  assert.equal(full.execution.session_zero, true);
  assert.equal(full.execution.admin_token, false);
  assert.equal(gpu.gpus[0].vram_free_bytes, 22 * GIB);
  assert.equal(gpu.gpus[0].temperature_c, 59);
  assert.equal(gpu.cuda_execution, "not_tested");
  assert.deepEqual(storage.candidate_nvme_drives, ["D:"]);
  assert.equal(storage.volumes[1].volume_to_disk_mapping, "verified_by_partition");
  assert.equal(memory.top_processes.length, 2);
  assert.equal(memory.gpu_memory[0].vram_used_bytes, 2 * GIB);
  assert.deepEqual(install.services.map(s => s.name), ["KTKQwenMCP"]);
  assert.equal(install.pending_reboot, false);
  assert.deepEqual(install.pending_reboot_sources, []);
  assert.equal(install.mcp_directory_exists, true);
  assert.equal(install.cuda_driver_dll_present, true);
  assert.equal(install.cuda_execution, "not_tested");
  assert.deepEqual(install.strata_processes, [{ name: "strata", pid: 348 }]);
  assert.deepEqual(install.updater_status, { status: "updated", version: "0.18.16", code: null });
  assert.equal(install.strata_user_scope, "unknown_in_service_context");
  assert.equal(install.pinned_download_network, "not_tested");
  assert.equal(install.user_runner_sync, null);
});

test("user runner diagnostic reveals only a bounded scheduler result, not owner/path/log content", () => {
  const rawReport = { schema: 1, code: "approved_job_requeued", version: "0.18.27",
    at: "2026-11-21T16:12:00.000Z", task_state: "Ready", task_last_result: 2147943785,
    task_last_run_utc: "2026-11-21T16:12:01.000Z", owner: "UNIQUE_OWNER_SECRET", path: "C:\\private-path" };
  const report = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics, user_runner_sync: rawReport });
  assert.deepEqual(report.user_runner_sync, { code: "approved_job_requeued", version: "0.18.27",
    at: "2026-11-21T16:12:00.000Z", task_state: "Ready", task_last_result: 2147943785,
    task_last_run_utc: "2026-11-21T16:12:01.000Z" });
  assert.doesNotMatch(JSON.stringify(report), /UNIQUE_OWNER_SECRET|C:\\\\private-path/);
  assert.equal(normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    user_runner_sync: { code: "SECRET\\nC:\\", task_state: "Running" } }).user_runner_sync, null);
});

test("LocalService Scheduler fallback returns only fixed event ID, time and result", () => {
  const base = raw.pc_install_diagnostics;
  const valid = normalizePcInstallDiagnostics({ ...base, user_task_status: "not_found",
    task_event_state: "found", task_event_id: 101,
    task_event_utc: "2026-11-21T18:15:01.0000000Z", task_event_result: 2147942402,
    task_event_message: "SECRET_USER C:\\personal\\file" });
  assert.equal(valid.user_updater_task, "not_found"); // Independent LocalService visibility.
  assert.equal(valid.task_event_state, "found");
  assert.equal(valid.task_event_id, 101);
  assert.equal(valid.task_event_utc, "2026-11-21T18:15:01.0000000Z");
  assert.equal(valid.task_event_result, 2147942402);
  assert.doesNotMatch(JSON.stringify(valid), /SECRET_USER|personal/);
  const invalid = normalizePcInstallDiagnostics({ ...base, task_event_state: "found",
    task_event_id: 999, task_event_utc: "SECRET_USER", task_event_result: "PATH_SECRET" });
  assert.equal(invalid.task_event_id, null);
  assert.equal(invalid.task_event_utc, null);
  assert.equal(invalid.task_event_result, null);
  const none = normalizePcInstallDiagnostics({ ...base, task_event_state: "none", task_event_id: 101 });
  assert.equal(none.task_event_state, "none");
  assert.equal(none.task_event_id, null);
});

test("verified SYSTEM task receipt exposes bounded diagnostics without user data", () => {
  const task = { version: "0.18.32", at: "2026-11-21T19:00:00.0000000Z",
    task_check: "observed", task_state: "Ready", task_binary_present: true,
    task_entry_present: false, task_last_info: "unavailable", task_last_result: 2147942402,
    task_last_run_utc: "2026-11-21T18:58:00.0000000Z", task_events: "found",
    task_event_id: 203, task_event_utc: "2026-11-21T18:58:01.0000000Z",
    task_event_result: 2147942402, user: "private-user-name", message: "C:\\private-path" };
  const result = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics, system_task_diagnostic: task });
  assert.equal(result.system_task_diagnostic.version, "0.18.32");
  assert.equal(result.system_task_diagnostic.task_entry_present, false);
  assert.equal(result.system_task_diagnostic.task_event_id, 203);
  assert.equal(result.system_task_diagnostic.task_last_result, 2147942402);
  assert.doesNotMatch(JSON.stringify(result), /private-user-name|private-path/);
  const malformed = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    system_task_diagnostic: { ...task, task_event_id: 999, task_event_result: "SECRET",
      task_binary_present: "C:\\secret", task_entry_present: "PASSWORD" } });
  assert.equal(malformed.system_task_diagnostic.task_event_id, null);
  assert.equal(malformed.system_task_diagnostic.task_event_result, null);
  assert.equal(malformed.system_task_diagnostic.task_binary_present, null);
  assert.equal(malformed.system_task_diagnostic.task_entry_present, null);
  const untrusted = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    system_task_diagnostic: { ...task, version: "C:\\tampered" } });
  assert.equal(untrusted.system_task_diagnostic, null);
});

test("SYSTEM receipt reports only the fixed LocalAI result and bounded progress", () => {
  const receipt = { version: "0.18.33", at: "2026-11-21T19:15:00.000Z", task_check: "observed",
    local_ai: { state: "observed", status: "failed", phase: "repairable",
      code: "local_ai_strata_install_incomplete", at: "2026-11-21T19:14:59.000Z",
      attempt: "PRIVATE_ATTEMPT", owner: "PRIVATE_OWNER", filename: "C:\\private" } };
  const normalized = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics, system_task_diagnostic: receipt });
  assert.deepEqual(normalized.system_task_diagnostic.local_ai, {
    state: "observed", status: "failed", phase: "repairable", code: "local_ai_strata_install_incomplete",
    at: "2026-11-21T19:14:59.000Z",
  });
  assert.doesNotMatch(JSON.stringify(normalized), /PRIVATE_ATTEMPT|PRIVATE_OWNER|private/);
  const invalid = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    system_task_diagnostic: { ...receipt, local_ai: { ...receipt.local_ai,
      code: "SECRET C:\\data", phase: "C:\\data", bytes_done: 11, bytes_total: 10 } } });
  assert.deepEqual(invalid.system_task_diagnostic.local_ai, {
    state: "observed", status: "failed", phase: null, code: null, at: "2026-11-21T19:14:59.000Z",
  });
  const progress = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    system_task_diagnostic: { ...receipt, local_ai: { ...receipt.local_ai, status: "running",
      bytes_done: 9876, bytes_total: 76966598276 } } });
  assert.equal(progress.system_task_diagnostic.local_ai.bytes_done, 9876);
  assert.equal(progress.system_task_diagnostic.local_ai.bytes_total, 76966598276);
  const missing = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    system_task_diagnostic: { ...receipt, local_ai: { state: "missing" } } });
  assert.deepEqual(missing.system_task_diagnostic.local_ai, { state: "missing" });
});

test("one-shot SYSTEM updater rotation receipt exposes only bounded result", () => {
  const report = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    user_runner_sync: { code: "updater_upgrade_only", version: "0.18.34", at: "2026-11-21T20:00:00.000Z" },
    updater_upgrade_registration: { version: "0.18.35", status: "scheduled", at: "2026-11-21T20:01:00.000Z",
      code: null, raw_error: "OWNER_SECRET" },
    updater_upgrade: { version: "0.18.34", status: "failed", at: "2026-11-21T20:02:00.000Z",
      code: "updater_oneshot_update_not_finished", log: "OWNER_SECRET", path: "C:\\PRIVATE" } });
  assert.equal(report.user_runner_sync.code, "updater_upgrade_only");
  assert.deepEqual(report.updater_upgrade_registration, { version: "0.18.35", status: "scheduled",
    at: "2026-11-21T20:01:00.000Z", code: null });
  assert.deepEqual(report.updater_upgrade, { version: "0.18.34", status: "failed",
    at: "2026-11-21T20:02:00.000Z", code: "updater_oneshot_update_not_finished", integrity_checks: null });
  assert.doesNotMatch(JSON.stringify(report), /OWNER_SECRET|PRIVATE/);
  const tampered = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    updater_upgrade: { version: "0.18.34", status: "upgraded", at: "2026-11-21T20:02:00.000Z",
      code: "C:\\PASSWORD" } });
  assert.equal(tampered.updater_upgrade.code, null);
  assert.equal(normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    updater_upgrade: { version: "bad", status: "upgraded", at: "fake" } }).updater_upgrade, null);
  const registrationFailed = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    updater_upgrade_registration: { version: "0.18.35", at: "2026-11-21T20:00:00.000Z",
      status: "failed", code: "updater_oneshot_release_missing" } });
  assert.equal(registrationFailed.updater_upgrade_registration.code, "updater_oneshot_release_missing");
  assert.equal(normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    updater_upgrade_registration: { version: "bad", at: "unverified", status: "scheduled" } }).updater_upgrade_registration, null);
});

test("fixed one-shot task and two receipt probes cannot disclose paths, errors or other jobs", () => {
  const report = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    user_runner_sync: { code: "diagnostic_only", version: "0.18.37", at: "2026-11-21T21:00:00.000Z" },
    updater_receipt_probe: { registration: "missing", completion: "unreadable_or_invalid", path: "C:\\PRIVATE" },
    updater_oneshot_task: { state: "not_found", last_result: 1, task_name: "PRIVATE_TASK", command: "PRIVATE_COMMAND" },
  });
  assert.equal(report.user_runner_sync.code, "diagnostic_only");
  assert.deepEqual(report.updater_receipt_probe, { registration: "missing", completion: "unreadable_or_invalid" });
  assert.deepEqual(report.updater_oneshot_task, { state: "not_found", last_result: 1 });
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
  const invalid = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    updater_receipt_probe: { registration: "C:\\SECRET", completion: "unexpected" },
    updater_oneshot_task: { state: "C:\\SECRET", last_result: -1 } });
  assert.deepEqual(invalid.updater_receipt_probe, { registration: "unknown", completion: "unknown" });
  assert.deepEqual(invalid.updater_oneshot_task, { state: "unknown", last_result: null });
});

test("SYSTEM integrity diagnostic reports only fixed booleans and never rotates on diagnosis", () => {
  const report = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    updater_upgrade: { version: "0.18.39", at: "2026-11-21T21:15:00.000Z", status: "diagnosed", code: null,
      integrity_checks: { action_single: true, executable_exact: true, arguments_exact: true,
        principal_literal: false, principal_resolves_system: true, account: "PRIVATE_ID", command: "C:\\SECRET" },
      path: "C:\\PRIVATE" } });
  assert.deepEqual(report.updater_upgrade, { version: "0.18.39", at: "2026-11-21T21:15:00.000Z",
    status: "diagnosed", code: null, integrity_checks: { action_single: true, executable_exact: true,
      arguments_exact: true, principal_literal: false, principal_resolves_system: true } });
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|SECRET|command|account/);
  const invalid = normalizePcInstallDiagnostics({ ...raw.pc_install_diagnostics,
    updater_upgrade: { version: "0.18.39", at: "2026-11-21T21:15:00.000Z", status: "diagnosed",
      integrity_checks: { action_single: "false", executable_exact: 1, arguments_exact: null,
        principal_literal: false, principal_resolves_system: true } } });
  assert.equal(invalid.updater_upgrade.integrity_checks.action_single, null);
  assert.equal(invalid.updater_upgrade.integrity_checks.executable_exact, null);
  assert.equal(invalid.updater_upgrade.integrity_checks.principal_literal, false);
});

test("PC performance advisor is read-only, reports RAM/VRAM pressure and refuses fictitious cleanups", async () => {
  const ok = normalize();
  const expected = buildPcPerformanceRecommendations(ok);
  assert.equal(expected.mode, "advice_only_no_pc_changes");
  assert.equal(expected.ram_available_bytes, 45 * GIB);
  assert.deepEqual(expected.recommendations, []);
  assert.ok(expected.unknowns.includes("pagefile_policy_not_measured"));
  assert.match(expected.note, /No RAM cache clearing/);
  const f = buildPcPerformanceRecommendations({ full: ok.full,
    gpu: normalizePcGpuAudit(raw.pc_gpu_audit, { status: "ok", gpus: [{ ...gpuRaw.gpus[0], vram_used_bytes: 17 * GIB }] }),
    memory: normalizePcMemoryAudit({ ...raw.pc_memory_audit, ram_free_bytes: 7 * GIB }, gpuRaw) });
  assert.ok(f.recommendations.includes("review_high_ram_usage_before_manual_model_load"));
  assert.ok(f.recommendations.includes("review_gpu_apps_before_manual_model_load"));
  let writes = 0;
  const tools = createWindowsToolRegistry({ runWindowsQuery: async name => raw[name], readNvidia: async () => gpuRaw,
    updater: async () => { writes++; throw Error("not allowed"); } });
  assert.equal((await tools.call("pc_performance_advice", {})).mode, "advice_only_no_pc_changes");
  assert.equal(writes, 0);
  await assert.rejects(() => tools.call("pc_performance_advice", { close: "chrome.exe" }), /invalid_arguments/);
  const unknown = await createWindowsToolRegistry({ runWindowsQuery: async () => { throw Error("unavailable"); } }).call("pc_performance_advice", {});
  assert.equal(unknown.ram_available_bytes, null);
});

test("unverified disk mapping and missing sensors are unknown, not invented NVMe/CUDA/pass", () => {
  const storage = normalizePcStorageAudit({ volumes: [{ ...raw.pc_storage_audit.volumes[1], mapping_verified: false, bus_type: "NVMe" }] });
  assert.equal(storage.volumes[0].bus_type, null);
  assert.deepEqual(storage.candidate_nvme_drives, []);
  const gpu = normalizePcGpuAudit({ display_drivers: [] }, { status: "unavailable", reason: "nvidia_smi_not_found", gpus: [] });
  assert.equal(gpu.status, "incomplete");
  assert.equal(gpu.cuda_execution, "not_tested");
  const full = normalizePcFullAudit({ ...raw.pc_full_audit, ram_free_bytes: null, pending_reboot: null, os_build: null });
  assert.equal(full.status, "incomplete");
  assert.equal(full.ram.free_bytes, null);
  assert.equal(full.os.windows_11, null);
  assert.equal(full.pending_reboot, null);
  const report = buildPcReadinessReport({ full, gpu, storage, memory: null, install: null });
  assert.equal(report.status, "unknown");
  assert.ok(report.next_actions.includes("complete_missing_read_only_observations"));
});

test("GPU audit preserves only bounded safe NVIDIA probe categories", () => {
  const gpu = normalizePcGpuAudit({ display_drivers: [] }, {
    status: "unavailable", reason: "nvidia_nvml_initialization_failed", gpus: [],
    attempts: [
      { location: "system32", full_reason: "nvidia_nvml_initialization_failed", basic_reason: "not_attempted", stderr: "PRIVATE" },
      { location: "nvsmi", full_reason: "nvidia_smi_nonzero_exit", basic_reason: "nvidia_smi_nonzero_exit" },
      { location: "C:\\Users\\PRIVATE", full_reason: "PRIVATE", basic_reason: "PRIVATE" },
    ],
  });
  assert.deepEqual(gpu.nvidia_attempts, [
    { location: "system32", full_reason: "nvidia_nvml_initialization_failed", basic_reason: "not_attempted" },
    { location: "nvsmi", full_reason: "nvidia_smi_nonzero_exit", basic_reason: "nvidia_smi_nonzero_exit" },
  ]);
  assert.doesNotMatch(JSON.stringify(gpu), /PRIVATE/);
  assert.equal(gpu.cuda_execution, "not_tested");
  const driverStopped = normalizePcGpuAudit({ display_drivers: [] }, {
    status: "unavailable", reason: "nvidia_driver_not_loaded", gpus: [],
    attempts: [{ location: "system32", full_reason: "nvidia_driver_not_loaded", basic_reason: "nvidia_nvml_library_unavailable" }],
  });
  assert.equal(driverStopped.nvidia_reason, "nvidia_driver_not_loaded");
  assert.equal(driverStopped.nvidia_attempts[0].basic_reason, "nvidia_nvml_library_unavailable");
});

test("slow disk provider never hides verified logical free space; verified NVMe requires separate partition mapping", async () => {
  const logical = { volumes: raw.pc_storage_audit.volumes.map(v => ({ drive: v.drive,
    total_bytes: v.total_bytes, free_bytes: v.free_bytes, filesystem: v.filesystem })) };
  const failed = createWindowsToolRegistry({ runWindowsQuery: async name => {
    if (name === "pc_storage_audit") return logical;
    throw Error("slow_storage_provider_secret");
  } });
  const unverified = await failed.call("pc_storage_audit", {});
  assert.equal(unverified.status, "observed");
  assert.equal(unverified.volumes[1].free_bytes, 290 * GIB);
  assert.equal(unverified.volumes[1].volume_to_disk_mapping, "unknown");
  assert.deepEqual(unverified.candidate_nvme_drives, []);
  const working = createWindowsToolRegistry({ runWindowsQuery: async name => name === "pc_storage_mapping"
    ? { volumes: [raw.pc_storage_audit.volumes[1]] } : logical });
  const verified = await working.call("pc_storage_audit", {});
  assert.deepEqual(verified.candidate_nvme_drives, ["D:"]);
  assert.equal(verified.volumes[1].disk_number, 1);
});

test("unresponsive Task Scheduler cannot hide KTK service status or pending-reboot diagnostics", async () => {
  const registry = createWindowsToolRegistry({ runWindowsQuery: async name => {
    if (name === "pc_install_diagnostics") return { ...raw.pc_install_diagnostics, user_task_status: null };
    throw Error("task_scheduler_unavailable_secret");
  } });
  const status = await registry.call("pc_install_diagnostics", {});
  assert.equal(status.status, "observed");
  assert.equal(status.services[0].name, "KTKQwenMCP");
  assert.equal(status.pending_reboot, false);
  assert.equal(status.user_updater_task, "unknown");
  assert.doesNotMatch(JSON.stringify(status), /task_scheduler_unavailable_secret/);
});

test("Windows 10, insufficient RAM/VRAM, and missing space cannot falsely pass readiness", () => {
  const ok = normalize();
  const report = buildPcReadinessReport(ok);
  assert.equal(report.status, "needs_action");
  assert.ok(report.next_actions.includes("perform_later_local_cuda_test"));
  assert.deepEqual(report.nvme_candidate_drives, ["D:"]);
  const old = normalizePcFullAudit({ ...raw.pc_full_audit, os: "Microsoft Windows 10 Pro", os_build: 19045,
    ram_total_bytes: 16 * GIB, ram_installed_bytes: 16 * GIB, ram_free_bytes: 3 * GIB });
  const small = normalizePcGpuAudit({}, { status: "ok", gpus: [{ ...gpuRaw.gpus[0], vram_total_bytes: 12 * GIB }] });
  const blocked = buildPcReadinessReport({ ...ok, full: old, gpu: small });
  assert.equal(blocked.status, "blocked");
  assert.deepEqual(blocked.blockers.sort(), ["gpu_below_target", "ram_below_target", "target_requires_windows_11"]);
  const noSpace = normalizePcStorageAudit({ volumes: [{ drive: "D:", total_bytes: 100 * GIB, free_bytes: 12 * GIB }] });
  assert.ok(buildPcReadinessReport({ ...ok, storage: noSpace }).next_actions.includes("free_target_disk_space"));
});

test("hardware-reserved RAM is not a blocker; unverified DIMM capacity remains unknown", () => {
  const usable = 68_396_376_064;
  const good = normalizePcFullAudit({ ...raw.pc_full_audit, ram_total_bytes: usable,
    ram_installed_bytes: 64 * GIB, pending_reboot: true,
    pending_reboot_sources: ["windows_update", "pending_file_rename", "SECRET"] });
  assert.equal(good.ram.installed_bytes, 64 * GIB);
  assert.deepEqual(good.pending_reboot_sources, ["windows_update", "pending_file_rename"]);
  const result = buildPcReadinessReport({ ...normalize(), full: good });
  assert.equal(result.status, "needs_action");
  assert.deepEqual(result.blockers, []);
  assert.ok(result.next_actions.includes("review_pending_reboot"));
  const unknown = normalizePcFullAudit({ ...raw.pc_full_audit, ram_total_bytes: usable, ram_installed_bytes: null });
  const report = buildPcReadinessReport({ ...normalize(), full: unknown });
  assert.equal(report.status, "unknown");
  assert.deepEqual(report.blockers, []);
  assert.ok(report.next_actions.includes("verify_installed_ram"));
  const shortfall = normalizePcFullAudit({ ...raw.pc_full_audit, ram_total_bytes: 32 * GIB,
    ram_installed_bytes: 32 * GIB, ram_free_bytes: 20 * GIB });
  assert.ok(buildPcReadinessReport({ ...normalize(), full: shortfall }).blockers.includes("ram_below_target"));
});

test("malicious, gigantic or invalid raw fields are dropped; no absolute paths or secrets are returned", () => {
  const bad = normalizePcMemoryAudit({ ...raw.pc_memory_audit, processes: [
    { name: "secret\nC:\\Users\\password", pid: 123, working_set_bytes: 1 },
    { name: "chrome", pid: -1, working_set_bytes: 1 },
    ...Array.from({ length: 50 }, (_, i) => ({ name: "process" + i, pid: i + 100, working_set_bytes: 500 }))
  ] }, { status: "unavailable", reason: "secret-driver-error" });
  assert.equal(bad.top_processes.length, 18);
  assert.doesNotMatch(JSON.stringify(bad), /password|secret-driver-error/);
  const unsigned = normalizePcGpuAudit({ display_drivers: [{ name: "malware\npassword", signed: false }] }, gpuRaw);
  assert.equal(unsigned.display_drivers.length, 0);
  assert.throws(() => normalizePcFullAudit(null), /invalid_pc_full_audit/);
});

test("new diagnostic MCP tools accept only empty objects, compose fixed queries and fail closed", async () => {
  const calls = [];
  const registry = createWindowsToolRegistry({
    runWindowsQuery: async (name, args) => { calls.push({ name, args }); if (!Object.hasOwn(raw, name)) throw Error("SECRET-DRIVER-PATH"); return raw[name]; },
    readNvidia: async () => gpuRaw,
  });
  for (const name of Object.keys(raw)) {
    assert.equal(registry.has(name), true);
    assert.equal(registry.list().find(t => t.name === name).annotations.readOnlyHint, true);
    await assert.rejects(() => registry.call(name, { command: "Remove-Item C:\\" }), /invalid_arguments/);
    assert.equal((await registry.call(name, {})).status, "observed");
  }
  const report = await registry.call("pc_readiness_report", {});
  assert.equal(report.status, "needs_action");
  assert.equal(report.mode, "read_only_no_installation");
  assert.deepEqual(Object.keys(report.evidence), ["full_audit", "gpu_audit", "storage_audit", "memory_audit", "install_diagnostics"]);
  assert.equal(calls.length, 16);
  assert.ok(calls.every(({ name, args }) => (Object.hasOwn(raw, name) || ["pc_storage_mapping", "pc_user_task_status", "pc_oneshot_task_status"].includes(name)) && Object.keys(args).length === 0));
  await assert.rejects(() => registry.call("pc_readiness_report", { install: true }), /invalid_arguments/);
  const broken = createWindowsToolRegistry({ runWindowsQuery: async name => name === "pc_gpu_audit" ? Promise.reject(Error("SECRET")) : raw[name], readNvidia: async () => gpuRaw });
  const missing = await broken.call("pc_readiness_report", {});
  assert.equal(missing.status, "unknown");
  assert.doesNotMatch(JSON.stringify(missing), /SECRET/);
});

test("Windows 11 diagnostic queries are static, bounded and read-only even when given hostile data", async () => {
  for (const name of [...Object.keys(raw), "pc_storage_mapping", "pc_user_task_status"]) {
    const captured = [];
    await runPowerShellQuery(name, {}, { platform: "win32", invoke: async (exe, argv, opts) => {
      captured.push({ exe, argv, opts });
      return { stdout: "{}", stderr: "secret-device-error" };
    } });
    const { argv, opts } = captured[0];
    const script = Buffer.from(argv[4], "base64").toString("utf16le");
    assert.match(script, /Get-CimInstance|Get-Process|Get-Service|Get-ScheduledTask|Get-Partition/);
    assert.doesNotMatch(script, /\b(?:Set-Item|New-Item|Remove-Item|Invoke-WebRequest|Start-Process|Start-Service|Stop-Service|Restart-Service|Invoke-Expression|Clear-Content|Set-ExecutionPolicy|Win32_Product)\b/i);
    if (name === "pc_install_diagnostics") {
      assert.match(script, /System32\\nvcuda\.dll/);
      assert.match(script, /KTK\\Updater\\status\.json/);
      assert.match(script, /pending_reboot_sources/);
    }
    if (name === "pc_full_audit") assert.match(script, /Win32_PhysicalMemory/);
    assert.equal(opts.shell, false);
    assert.equal(opts.timeout, ["pc_storage_mapping", "pc_user_task_status"].includes(name) ? 9000 : 30000);
    assert.equal(opts.maxBuffer, 40960);
    assert.deepEqual(JSON.parse(Buffer.from(opts.env.QWEN_MCP_ARGS_B64, "base64").toString("utf8")), {});
    assert.deepEqual(Object.keys(opts.env).sort(), ["COMPUTERNAME", "PSModulePath", "QWEN_MCP_ARGS_B64", "SystemRoot", "WINDIR", "ProgramFiles", "ProgramData", "PATH"].sort());
    assert.equal(opts.env.PATH, "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0");
    await assert.rejects(() => runPowerShellQuery(name, {}, { platform: "linux" }), /windows_unavailable/);
  }
});

test("mobile ancestor ACL receipt is bounded and contains only fixed role and permission classes",()=>{
  const row={role:"ktk",status:"observed",owner:"administrators",protected:false,truncated:false,
    conflicts:[{principal:"users",write_mask:4,inherited:true,inheritance:2,propagation:2,sid:"PRIVATE_SID"}],path:"PRIVATE_PATH"};
  const input={...raw.pc_install_diagnostics,user_runner_sync:{code:"user_runner_mobile_acl_existing_write_untrusted",version:"0.18.68",mobile_acl:[row]}};
  const report=normalizePcInstallDiagnostics(input).user_runner_sync;
  assert.deepEqual(report.mobile_acl,[{role:"ktk",status:"observed",owner:"administrators",protected:false,truncated:false,
    conflicts:[{principal:"users",write_mask:4,inherited:true,inheritance:2,propagation:2}]}]);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/);
  for(const invalid of [[row,row],[{...row,role:"arbitrary_path"}],[{...row,conflicts:[{...row.conflicts[0],write_mask:1}]}],[{...row,conflicts:[{...row.conflicts[0],write_mask:4294967300}]}],[{...row,conflicts:[{...row.conflicts[0],principal:"PRIVATE_SID"}]}],[{...row,conflicts:Array(5).fill(row.conflicts[0])}]]){
    assert.equal(normalizePcInstallDiagnostics({...input,user_runner_sync:{...input.user_runner_sync,mobile_acl:invalid}}).user_runner_sync.mobile_acl,null);
  }
});

test("0.18.69 keeps the bounded ACL diagnostic",()=>{
  const input={...raw.pc_install_diagnostics,user_runner_sync:{code:"user_runner_mobile_acl_child_inherits",version:"0.18.69",mobile_acl:[{role:"ktk",status:"observed",owner:"administrators",protected:false,conflicts:[],truncated:false}]}};
  assert.equal(normalizePcInstallDiagnostics(input).user_runner_sync.mobile_acl[0].role,"ktk");
});
