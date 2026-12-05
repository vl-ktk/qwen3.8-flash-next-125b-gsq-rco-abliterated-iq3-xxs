// Windows 11 target diagnostic normalization. The raw values originate only
// from fixed, read-only PowerShell queries; no personal paths or registry data.
import { MODEL_TARGET } from "./model-preflight.mjs";

const GIB = 1024 ** 3;
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
const list = (v, max) => Array.isArray(v) ? v.slice(0, max) : [];
const bytes = v => v === null || v === undefined || v === "" ? null : Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null;
const integer = (v, max = Number.MAX_SAFE_INTEGER) => { const n = bytes(v); return n !== null && n <= max ? n : null; };
const text = (v, max = 120) => typeof v === "string" && v.length > 0 && v.length <= max && !/[\r\n\0]/.test(v) ? v : null;
const bool = v => typeof v === "boolean" ? v : null;
const drive = v => typeof v === "string" && /^[A-Za-z]:$/.test(v) ? v.toUpperCase() : null;
const cappedMemory = (total, free) => free !== null && total !== null && free <= total ? free : null;
const REBOOT_SOURCES = new Set(["component_based_servicing", "windows_update", "pending_file_rename"]);
const rebootSources = raw => bool(raw.pending_reboot) === true ? list(raw.pending_reboot_sources, 3)
  .filter(source => REBOOT_SOURCES.has(source)) : [];
const GPU_PROBE_REASONS = new Set(["nvidia_smi_timeout", "nvidia_smi_access_denied", "nvidia_smi_nonzero_exit",
  "nvidia_smi_failed", "nvidia_nvml_driver_mismatch", "nvidia_nvml_library_unavailable",
  "nvidia_nvml_permission_denied", "nvidia_nvml_no_devices", "nvidia_nvml_initialization_failed",
  "nvidia_smi_invalid_arguments", "nvidia_smi_unsupported_operation", "nvidia_smi_query_not_found",
  "nvidia_gpu_external_power_issue", "nvidia_driver_not_loaded", "nvidia_gpu_interrupt_issue",
  "nvidia_nvml_unsupported_function", "nvidia_gpu_inforom_corrupted", "nvidia_gpu_inaccessible",
  "nvidia_internal_driver_error", "invalid_gpu_output", "not_attempted"]);
const gpuAttempts = raw => list(raw?.attempts, 2).filter(a => record(a) && ["system32", "nvsmi"].includes(a.location))
  .map(a => ({ location: a.location,
    full_reason: GPU_PROBE_REASONS.has(a.full_reason) ? a.full_reason : "unknown",
    basic_reason: GPU_PROBE_REASONS.has(a.basic_reason) ? a.basic_reason : "unknown" }));

export function normalizePcFullAudit(raw) {
  if (!record(raw)) throw Error("invalid_pc_full_audit");
  const build = integer(raw.os_build, 999999);
  const name = text(raw.os, 160);
  const isWin11 = build === null || !name ? null : /Windows 11/i.test(name) && build >= 22000;
  const total = bytes(raw.ram_total_bytes);
  const measuredInstalled = bytes(raw.ram_installed_bytes);
  const installed = measuredInstalled !== null && (total === null || measuredInstalled >= total) ? measuredInstalled : null;
  const free = cappedMemory(total, bytes(raw.ram_free_bytes));
  const committed = bytes(raw.committed_bytes);
  const limit = bytes(raw.commit_limit_bytes);
  return {
    status: name && isWin11 !== null && total !== null ? "observed" : "incomplete",
    os: { name, version: text(raw.os_version, 48), build, architecture: text(raw.architecture, 48), windows_11: isWin11 },
    cpu: { model: text(raw.processor, 160), cores: integer(raw.cores, 256), threads: integer(raw.threads, 1024), avx2: "not_tested" },
    ram: { total_bytes: total, installed_bytes: installed, free_bytes: free, committed_bytes: committed, commit_limit_bytes: limit !== null && committed !== null && limit >= committed ? limit : null },
    pagefiles: list(raw.pagefiles, 8).map(item => ({ allocated_bytes: integer(item?.allocated_mb, 2 ** 32) === null ? null : integer(item.allocated_mb, 2 ** 32) * 1024 ** 2,
      used_bytes: integer(item?.used_mb, 2 ** 32) === null ? null : integer(item.used_mb, 2 ** 32) * 1024 ** 2 })),
    pending_reboot: bool(raw.pending_reboot),
    pending_reboot_sources: rebootSources(raw),
    execution: { session_zero: bool(raw.session_zero), admin_token: bool(raw.admin_token) },
    note: "Windows 11 is the recorded target. A Windows 10 MCP host is not proof of friend-PC readiness; CPU instructions and CUDA execution are untested.",
  };
}

export function normalizePcGpuAudit(raw, nvidia) {
  if (!record(raw)) throw Error("invalid_pc_gpu_audit");
  const gpus = nvidia?.status === "ok" && Array.isArray(nvidia.gpus) ? nvidia.gpus.slice(0, 16).map(gpu => {
    const total = bytes(gpu?.vram_total_bytes);
    const used = cappedMemory(total, bytes(gpu?.vram_used_bytes));
    return {
      index: integer(gpu?.index, 255), name: text(gpu?.name, 160), driver_version: text(gpu?.driver_version, 40),
      vram_total_bytes: total, vram_used_bytes: used, vram_free_bytes: total !== null && used !== null ? total - used : null,
      utilization_percent: integer(gpu?.utilization_percent, 100), temperature_c: integer(gpu?.temperature_c, 150),
    };
  }) : [];
  const displayDrivers = list(raw.display_drivers, 8).map(d => ({
    name: text(d?.name, 160), driver_version: text(d?.driver_version, 80), signed: bool(d?.signed),
  })).filter(d => d.name);
  return {
    status: nvidia?.status === "ok" ? "observed" : "incomplete",
    nvidia_status: nvidia?.status === "ok" ? "ok" : "unavailable",
    nvidia_reason: nvidia?.status === "ok" ? null : text(nvidia?.reason, 80) ?? "gpu_inventory_unavailable",
    nvidia_attempts: nvidia?.status === "ok" ? [] : gpuAttempts(nvidia),
    gpus, display_drivers: displayDrivers,
    cuda_execution: "not_tested", cuda_engine_compatibility: "unknown",
    note: "Driver metadata and nvidia-smi do not prove CUDA execution. Windows WDDM may leave process-level VRAM unavailable.",
  };
}

export function normalizePcStorageAudit(raw) {
  if (!record(raw)) throw Error("invalid_pc_storage_audit");
  const volumes = list(raw.volumes, 32).map(v => {
    const name = drive(v?.drive);
    const total = bytes(v?.total_bytes);
    const free = cappedMemory(total, bytes(v?.free_bytes));
    const bus = text(v?.bus_type, 32);
    const mapped = bool(v?.mapping_verified) === true && bus !== null;
    return {
      drive: name, total_bytes: total, free_bytes: free, filesystem: text(v?.filesystem, 32),
      disk_number: mapped ? integer(v?.disk_number, 4096) : null,
      bus_type: mapped ? bus : null, media_type: mapped ? text(v?.media_type, 32) : null,
      disk_health: mapped ? text(v?.disk_health, 32) : null,
      volume_to_disk_mapping: mapped ? "verified_by_partition" : "unknown",
      recommended_space: free === null ? "unknown" : free >= MODEL_TARGET.recommended_free_bytes ? "yes" : "no",
    };
  }).filter(v => v.drive);
  return {
    status: volumes.length ? "observed" : "incomplete",
    volumes, recommended_free_bytes: MODEL_TARGET.recommended_free_bytes,
    candidate_nvme_drives: volumes.filter(v => v.bus_type?.toLowerCase() === "nvme" && v.recommended_space === "yes").map(v => v.drive),
    candidate_space_only: volumes.filter(v => v.recommended_space === "yes").map(v => v.drive),
    note: "Bus/media claims apply only when partition-to-disk mapping succeeds. Disk health is not a SMART endurance test; write access and CUDA are not tested.",
  };
}

export function normalizePcMemoryAudit(raw, nvidia) {
  if (!record(raw)) throw Error("invalid_pc_memory_audit");
  const total = bytes(raw.ram_total_bytes);
  const free = cappedMemory(total, bytes(raw.ram_free_bytes));
  const processes = list(raw.processes, 20).map(p => ({ name: text(p?.name, 96), pid: integer(p?.pid, 0xFFFFFFFF), working_set_bytes: bytes(p?.working_set_bytes) })).filter(p => p.name && p.pid !== null);
  const gpu = normalizePcGpuAudit({ display_drivers: [] }, nvidia);
  return {
    status: total !== null && free !== null ? "observed" : "incomplete",
    ram: { total_bytes: total, available_bytes: free, used_estimate_bytes: total !== null && free !== null ? total - free : null,
      committed_bytes: bytes(raw.committed_bytes), commit_limit_bytes: bytes(raw.commit_limit_bytes) },
    top_processes: processes, gpu_status: gpu.nvidia_status,
    gpu_memory: gpu.gpus.map(g => ({ index: g.index, vram_total_bytes: g.vram_total_bytes, vram_used_bytes: g.vram_used_bytes, vram_free_bytes: g.vram_free_bytes })),
    note: "Read-only counters; no process termination, standby-cache flushing, memory cleaning, or GPU reset.",
  };
}

function normalizeMobileAclDiagnostic(raw) {
  if (!Array.isArray(raw) || raw.length > 3) return null;
  const roles = new Set(), result = [];
  for (const row of raw) {
    if (!record(row) || !["ktk","updater","public"].includes(row.role) || roles.has(row.role) ||
        !["observed","unavailable","untrusted_path"].includes(row.status) ||
        !["system","administrators","other","unknown"].includes(row.owner) ||
        !Array.isArray(row.conflicts) || row.conflicts.length > 4) return null;
    roles.add(row.role);
    const conflicts = [];
    for (const ace of row.conflicts) {
      if (!record(ace) || !["users","authenticated_users","everyone","creator_owner","local_service","network_service","other"].includes(ace.principal) ||
          !Number.isSafeInteger(ace.write_mask) || ace.write_mask <= 0 || ace.write_mask > 0xD0156 || (ace.write_mask & ~0xD0156) !== 0 ||
          typeof ace.inherited !== "boolean" || !Number.isInteger(ace.inheritance) || ace.inheritance < 0 || ace.inheritance > 3 ||
          !Number.isInteger(ace.propagation) || ace.propagation < 0 || ace.propagation > 3) return null;
      conflicts.push({principal:ace.principal,write_mask:ace.write_mask,inherited:ace.inherited,inheritance:ace.inheritance,propagation:ace.propagation});
    }
    result.push({role:row.role,status:row.status,owner:row.owner,protected:bool(row.protected),conflicts,truncated:row.truncated === true});
  }
  return result;
}

export function normalizePcInstallDiagnostics(raw) {
  if (!record(raw)) throw Error("invalid_pc_install_diagnostics");
  const known = new Set(["KTKQwenMCP", "KTKQwenTunnel", "KTKQwenUpdater"]);
  const services = list(raw.services, 3).map(s => ({
    name: text(s?.name, 50), status: text(s?.status, 40), start_type: text(s?.start_type, 40),
  })).filter(s => known.has(s.name));
  const running = list(raw.strata_processes, 8).map(p => ({
    name: text(p?.name, 64), pid: integer(p?.pid, 0xFFFFFFFF),
  })).filter(p => ["strata", "strata-server"].includes(p.name) && p.pid !== null);
  const updater = record(raw.updater_status) ? {
    status: text(raw.updater_status.status, 32),
    version: text(raw.updater_status.version, 32),
    code: text(raw.updater_status.code, 64),
  } : null;
  const report = record(raw.user_runner_sync) ? raw.user_runner_sync : null;
  const rawCode = text(report?.code, 64);
  const sync = report && /^(?:user_runner_[a-z_]{3,55}|approved_job_requeued|awaiting_user_login|no_prior_approved_job|updater_upgrade_only|diagnostic_only)$/.test(rawCode ?? "") ? {
    code: rawCode,
    version: /^0\.18\.[1-9][0-9]{0,3}$/.test(report.version ?? "") ? report.version : null,
    at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(report.at ?? "") ? report.at : null,
    task_state: ["Ready", "Running", "Queued", "Disabled", "unknown"].includes(report.task_state) ? report.task_state : "unknown",
    task_last_result: integer(report.task_last_result, 0xFFFFFFFF),
    task_last_run_utc: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(report.task_last_run_utc ?? "") ? report.task_last_run_utc : null,
  } : null;
  if (sync && ["0.18.68","0.18.69","0.18.70","0.18.71","0.18.72","0.18.73","0.18.74","0.18.75","0.18.76","0.18.77","0.18.78","0.18.79"].includes(report.version) && report.mobile_acl !== undefined) sync.mobile_acl = normalizeMobileAclDiagnostic(report.mobile_acl);
  const systemReport = record(raw.system_task_diagnostic) ? raw.system_task_diagnostic : null;
  const reportTime = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) ? value : null;
  const upgrade = record(raw.updater_upgrade) ? raw.updater_upgrade : null;
  const registration = record(raw.updater_upgrade_registration) ? raw.updater_upgrade_registration : null;
  const upgradeStatus = upgrade && /^0\.18\.[1-9][0-9]{0,3}$/.test(upgrade.version ?? "") && reportTime(upgrade.at) &&
    ["upgraded", "failed", "diagnosed"].includes(upgrade.status) ? {
      version: upgrade.version, at: reportTime(upgrade.at), status: upgrade.status,
      code: /^updater_oneshot_[a-z_]{3,55}$/.test(upgrade.code ?? "") ? upgrade.code : null,
      integrity_checks: record(upgrade.integrity_checks) ? {
        action_single: bool(upgrade.integrity_checks.action_single),
        executable_exact: bool(upgrade.integrity_checks.executable_exact),
        arguments_exact: bool(upgrade.integrity_checks.arguments_exact),
        principal_literal: bool(upgrade.integrity_checks.principal_literal),
        principal_resolves_system: bool(upgrade.integrity_checks.principal_resolves_system),
      } : null,
    } : null;
  const registrationStatus = registration && /^0\.18\.[1-9][0-9]{0,3}$/.test(registration.version ?? "") && reportTime(registration.at) &&
    ["attempted", "scheduled", "failed"].includes(registration.status) ? {
      version: registration.version, at: reportTime(registration.at), status: registration.status,
      code: /^updater_oneshot_[a-z_]{3,55}$/.test(registration.code ?? "") ? registration.code : null,
    } : null;
  const receiptProbe = record(raw.updater_receipt_probe) ? raw.updater_receipt_probe : null;
  const receiptStates = new Set(["unknown", "readable_valid", "invalid_schema", "unreadable_or_invalid", "untrusted_or_size", "missing", "unavailable"]);
  const safeReceiptState = state => receiptStates.has(state) ? state : "unknown";
  const boundedReceiptProbe = receiptProbe ? {
    registration: safeReceiptState(receiptProbe.registration), completion: safeReceiptState(receiptProbe.completion),
  } : null;
  const rawOneShotTask = record(raw.updater_oneshot_task) ? raw.updater_oneshot_task : null;
  const taskStates = new Set(["Ready", "Running", "Queued", "Disabled", "not_found", "unavailable", "unknown"]);
  const oneShotTask = rawOneShotTask ? {
    state: taskStates.has(rawOneShotTask.state) ? rawOneShotTask.state : "unknown",
    last_result: integer(rawOneShotTask.last_result, 0xFFFFFFFF),
  } : null;
  const systemEventState = ["found", "none", "unavailable"].includes(systemReport?.task_events) ? systemReport.task_events : "unknown";
  const userAi = record(systemReport?.local_ai) ? systemReport.local_ai : null;
  const aiState = ["observed", "missing", "unavailable"].includes(userAi?.state) ? userAi.state : "unknown";
  const aiStatus = aiState === "observed" && ["running", "completed", "failed"].includes(userAi?.status) && reportTime(userAi?.at) ? {
    state: "observed", status: userAi.status, at: reportTime(userAi.at),
    phase: /^[a-z0-9_]{1,70}$/.test(userAi.phase ?? "") ? userAi.phase : null,
    code: /^[a-z][a-z0-9_]{2,80}$/.test(userAi.code ?? "") ? userAi.code : null,
    ...(Number.isSafeInteger(userAi.bytes_done) && Number.isSafeInteger(userAi.bytes_total) &&
      userAi.bytes_done >= 0 && userAi.bytes_done <= userAi.bytes_total && userAi.bytes_total <= 100000000000 ?
      { bytes_done: userAi.bytes_done, bytes_total: userAi.bytes_total } : {}),
  } : { state: aiState === "observed" ? "unknown" : aiState };
  const systemDiag = systemReport && /^0\.18\.[1-9][0-9]{0,3}$/.test(systemReport.version ?? "") && reportTime(systemReport.at) ? {
    version: systemReport.version, at: reportTime(systemReport.at),
    task_check: ["observed", "unavailable"].includes(systemReport.task_check) ? systemReport.task_check : "unknown",
    task_state: ["Ready", "Running", "Queued", "Disabled", "unknown"].includes(systemReport.task_state) ? systemReport.task_state : "unknown",
    task_binary_present: bool(systemReport.task_binary_present), task_entry_present: bool(systemReport.task_entry_present),
    task_last_info: systemReport.task_last_info === "unavailable" ? "unavailable" : "unknown",
    task_last_result: integer(systemReport.task_last_result, 0xFFFFFFFF),
    task_last_run_utc: reportTime(systemReport.task_last_run_utc),
    task_events: systemEventState,
    task_event_id: systemEventState === "found" && [100, 101, 102, 103, 200, 201, 203].includes(systemReport.task_event_id) ? systemReport.task_event_id : null,
    task_event_utc: systemEventState === "found" ? reportTime(systemReport.task_event_utc) : null,
    task_event_result: systemEventState === "found" ? integer(systemReport.task_event_result, 0xFFFFFFFF) : null,
    local_ai: aiStatus,
  } : null;
  // Scheduler Operational log is only a bounded fallback when the SYSTEM
  // updater's older in-memory task inspector has not been restarted.
  const taskEventState = ["found", "none", "unavailable"].includes(raw.task_event_state) ? raw.task_event_state : "unknown";
  const taskEventId = [100, 101, 102, 103, 200, 201, 203].includes(raw.task_event_id) ? raw.task_event_id : null;
  const taskEventUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(raw.task_event_utc ?? "") ? raw.task_event_utc : null;
  const taskEventResult = integer(raw.task_event_result, 0xFFFFFFFF);
  return {
    status: bool(raw.pending_reboot) === null ? "incomplete" : "observed",
    pending_reboot: bool(raw.pending_reboot), pending_reboot_sources: rebootSources(raw), services,
    user_updater_task: text(raw.user_task_status, 40) ?? "unknown",
    task_event_state: taskEventState,
    task_event_id: taskEventState === "found" ? taskEventId : null,
    task_event_utc: taskEventState === "found" ? taskEventUtc : null,
    task_event_result: taskEventState === "found" ? taskEventResult : null,
    mcp_directory_exists: bool(raw.mcp_directory_exists),
    updater_status: updater,
    updater_upgrade: upgradeStatus,
    updater_upgrade_registration: registrationStatus,
    updater_receipt_probe: boundedReceiptProbe,
    updater_oneshot_task: oneShotTask,
    user_runner_sync: sync,
    system_task_diagnostic: systemDiag,
    strata_processes: running, strata_user_scope: "unknown_in_service_context",
    cuda_driver_dll_present: bool(raw.cuda_driver_dll_present), cuda_execution: "not_tested",
    install_logs: "not_read_to_avoid_secrets", pinned_download_network: "not_tested",
    note: "Machine KTK status, fixed process names and NVIDIA driver DLL presence only. Per-user Strata installation, network, full CUDA runtime, and log contents cannot be inferred from a SYSTEM service.",
  };
}

export function buildPcReadinessReport({ full, gpu, storage, memory, install }) {
  const evidence = { full_audit: full?.status ?? "unavailable", gpu_audit: gpu?.status ?? "unavailable",
    storage_audit: storage?.status ?? "unavailable", memory_audit: memory?.status ?? "unavailable",
    install_diagnostics: install?.status ?? "unavailable" };
  const blockers = [];
  const actions = [];
  let unknown = Object.values(evidence).some(s => s !== "observed");
  if (full?.os?.windows_11 === false) blockers.push("target_requires_windows_11");
  if (full?.os?.architecture && !/64/.test(full.os.architecture)) blockers.push("windows_x64_required");
  if (full?.ram?.installed_bytes !== null && full?.ram?.installed_bytes !== undefined) {
    if (full.ram.installed_bytes < MODEL_TARGET.target_ram_bytes) blockers.push("ram_below_target");
  } else if (full?.ram?.total_bytes !== null && full?.ram?.total_bytes !== undefined && full.ram.total_bytes < MODEL_TARGET.target_ram_bytes) {
    // Older installed packages have only usable RAM. Do not treat a small
    // hardware reservation as proven physical DIMM shortfall.
    actions.push("verify_installed_ram");
    unknown = true;
  }
  const gpuTotals = gpu?.gpus?.map(g => g.vram_total_bytes).filter(v => v !== null) ?? [];
  if (gpuTotals.length && Math.max(...gpuTotals) < MODEL_TARGET.target_vram_bytes) blockers.push("gpu_below_target");
  if (gpu?.nvidia_status === "ok" && !gpuTotals.length) actions.push("verify_nvidia_vram");
  const available = storage?.volumes?.filter(v => v.recommended_space === "yes") ?? [];
  if (storage?.status === "observed" && !available.length) actions.push("free_target_disk_space");
  if (storage?.status === "observed" && available.length && !storage.candidate_nvme_drives.length) actions.push("verify_nvme_mapping");
  if (install?.pending_reboot === true || full?.pending_reboot === true) actions.push("review_pending_reboot");
  if (gpu?.cuda_execution !== "verified") actions.push("perform_later_local_cuda_test");
  if (unknown) actions.push("complete_missing_read_only_observations");
  return {
    status: blockers.length ? "blocked" : unknown ? "unknown" : actions.length ? "needs_action" : "ready",
    mode: "read_only_no_installation", target_os: "Windows 11 x64",
    evidence, blockers, next_actions: [...new Set(actions)],
    nvme_candidate_drives: storage?.candidate_nvme_drives ?? [],
    note: "Not a CUDA or model acceptance test. No installation, model download or system configuration took place.",
  };
}

// Stage 2 advice is deliberately read-only. Windows power plans, startup apps,
// pagefile policy and third-party processes are never changed from remote MCP.
export function buildPcPerformanceRecommendations({ full, gpu, memory }) {
  const gib = 1024 ** 3;
  const available = memory?.ram?.available_bytes ?? full?.ram?.free_bytes ?? null;
  const gpus = Array.isArray(gpu?.gpus) ? gpu.gpus : [];
  const vram = gpus.map(g => ({ index: g.index, free_bytes: g.vram_free_bytes, total_bytes: g.vram_total_bytes }));
  const recommendations = [];
  if (available !== null && available < 16 * gib) recommendations.push("review_high_ram_usage_before_manual_model_load");
  if (vram.some(g => g.total_bytes && g.free_bytes !== null && g.free_bytes < g.total_bytes / 2))
    recommendations.push("review_gpu_apps_before_manual_model_load");
  if (full?.pending_reboot === true) recommendations.push("review_pending_reboot_before_installation");
  if (full?.os?.windows_11 === false) recommendations.push("use_recorded_windows_11_target_for_model");
  return {
    mode: "advice_only_no_pc_changes", target_os: "Windows 11 x64",
    ram_available_bytes: available, gpu_free_bytes: vram,
    recommendations, unknowns: [
      "power_plan_not_measured", "startup_apps_not_measured", "pagefile_policy_not_measured",
      "gpu_process_vram_attribution_not_guaranteed", "cuda_execution_not_tested",
    ],
    safe_manual_review: [
      "Windows 11 Settings > System > Power & battery > Power mode; review the performance setting.",
      "Windows 11 Task Manager > Startup apps; review non-KTK apps without automatic disabling.",
      "Windows 11 Settings > System > Storage; use built-in recommendations rather than remote file deletion.",
      "Review the Windows-managed pagefile and pending reboot; do not force an undocumented fixed size.",
      "Close competing RAM/VRAM-heavy apps manually before pressing Load model; the MCP will not kill them.",
    ],
    note: "No RAM cache clearing, GPU reset, driver update, third-party process stop, OS cleanup, registry edit or model load occurred.",
  };
}
