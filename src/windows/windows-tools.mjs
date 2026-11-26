import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants } from "node:fs";
import { realpath, stat, open } from "node:fs/promises";
import path from "node:path";
import { collectWindowsMonitoring, queryNvidiaGpus } from "./monitoring.mjs";
import { getAdminStatus, WINDOWS_MCP_VERSION } from "./administration.mjs";
import { normalizePcPreflight, normalizeStorageCheck, normalizeRuntimeCheck, buildInstallationPlan } from "./model-preflight.mjs";
import { normalizePcFullAudit, normalizePcGpuAudit, normalizePcStorageAudit, normalizePcMemoryAudit, normalizePcInstallDiagnostics, buildPcReadinessReport, buildPcPerformanceRecommendations } from "./pc-diagnostics.mjs";
import { callLocalUpdater, validateUpdateOffer } from "./remote-update.mjs";
import { validateMaintenancePreview, validateMaintenanceApply } from "./pc-maintenance.mjs";
import { validateLocalAiPrepare, validateLocalAiConfirm } from "./local-ai-remote.mjs";
import { validateAcceptanceConfirmation } from "./local-ai-acceptance-remote.mjs";
import { validateMobileSetupPreview, validateMobileSetupConfirmation } from "./mobile-setup-remote.mjs";

const execFileAsync = promisify(execFile);
const MAX_READ = 32 * 1024;
const MAX_TEXT = 40 * 1024;
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,96}$/;
const READ_EXTENSIONS = new Set([".txt", ".log", ".md", ".csv", ".json", ".yaml", ".yml"]);
const BLOCKED_NAMES = /(?:^|[_.-])(\.env|id_rsa|id_ed25519|passwords?|secrets?|credentials?|tokens?|private|apikeys?|api_keys?)(?:$|[_.-])/i;
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const safeError = code => Object.assign(new Error(code), { code });

// All scripts are static; no request argument is concatenated into executable
// PowerShell. JSON arguments are passed through a separate base64 environment
// variable and converted into data inside the script. No arbitrary PS API.
const PREFIX = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$a = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:QWEN_MCP_ARGS_B64)) | ConvertFrom-Json
`;
const SCRIPTS = Object.freeze({
  system_info: PREFIX + `
$os = Get-CimInstance -ClassName Win32_OperatingSystem
$cpu = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
$machine = Get-CimInstance -ClassName Win32_ComputerSystem
[pscustomobject]@{
  computer_name = $env:COMPUTERNAME
  os = $os.Caption
  os_version = $os.Version
  os_build = $os.BuildNumber
  architecture = $os.OSArchitecture
  processor = $cpu.Name
  cores = $cpu.NumberOfCores
  threads = $cpu.NumberOfLogicalProcessors
  ram_bytes = $machine.TotalPhysicalMemory
} | ConvertTo-Json -Depth 4 -Compress
`,
  process_list: PREFIX + `
$processes = @(Get-Process | Where-Object { -not $a.name -or $_.ProcessName -eq $a.name } |
  Sort-Object -Property WorkingSet64 -Descending | Select-Object -First $a.limit |
  ForEach-Object { [pscustomobject]@{ name = $_.ProcessName; pid = $_.Id;
    cpu_seconds = $_.CPU; memory_bytes = $_.WorkingSet64 } })
ConvertTo-Json -InputObject $processes -Depth 4 -Compress
`,
  service_status: PREFIX + `
$services = @(Get-Service | Where-Object { $_.Name -eq $a.name } |
  ForEach-Object { [pscustomobject]@{ name = $_.Name; display_name = $_.DisplayName;
    status = $_.Status.ToString();
    startup_type = $(if ($null -ne $_.StartType) { $_.StartType.ToString() } else { 'unknown' }) } })
ConvertTo-Json -InputObject $services -Depth 4 -Compress
`,
  app_status: PREFIX + `
$procs = @(Get-Process | Where-Object { $_.ProcessName -eq $a.name } |
  Select-Object -First 50 | ForEach-Object { [pscustomobject]@{
    name = $_.ProcessName; pid = $_.Id; memory_bytes = $_.WorkingSet64 } })
[pscustomobject]@{ name = $a.name; running = ($procs.Count -gt 0); instances = $procs } |
  ConvertTo-Json -Depth 5 -Compress
`,
  system_monitor: PREFIX + `
$os = Get-CimInstance -ClassName Win32_OperatingSystem
$cpuLoad = $null
try {
  $cpu = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -ErrorAction Stop
  if ($null -ne $cpu) { $cpuLoad = $cpu.PercentProcessorTime }
} catch { $cpuLoad = $null }
$disks = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' |
  ForEach-Object { [pscustomobject]@{ drive = $_.DeviceID;
    total_bytes = $_.Size; free_bytes = $_.FreeSpace } })
$events = @()
$eventsStatus = 'ok'
try {
  $events = @(Get-WinEvent -FilterHashtable @{LogName='System'; Level=@(1,2);
      StartTime=(Get-Date).AddHours(-24)} -MaxEvents 5 -ErrorAction Stop |
    ForEach-Object { [pscustomobject]@{event_id=$_.Id; provider=$_.ProviderName;
      at=$_.TimeCreated.ToUniversalTime().ToString('o'); level=$_.LevelDisplayName} })
} catch { $eventsStatus = 'unavailable_or_empty' }
[pscustomobject]@{
  cpu_usage_percent = $cpuLoad
  ram_total_bytes = ([int64]$os.TotalVisibleMemorySize * 1024)
  ram_free_bytes = ([int64]$os.FreePhysicalMemory * 1024)
  fixed_disks = $disks
  events = $events
  events_status = $eventsStatus
} | ConvertTo-Json -Depth 6 -Compress
`,
  pc_preflight: PREFIX + `
$os = Get-CimInstance -ClassName Win32_OperatingSystem
$cpu = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
$machine = Get-CimInstance -ClassName Win32_ComputerSystem
$installedRam = $null
try {
  $ramModules = @(Get-CimInstance -ClassName Win32_PhysicalMemory -ErrorAction Stop)
  if ($ramModules.Count -gt 0 -and $ramModules.Count -le 32) {
    $installedRam = [decimal]0
    foreach ($module in $ramModules) {
      $capacity = [decimal]$module.Capacity
      if ($capacity -le 0) { throw 'invalid_module_capacity' }
      $installedRam += $capacity
    }
    $installedRam = [int64]$installedRam
  }
} catch { $installedRam = $null }
$sessionZero = [System.Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
[pscustomobject]@{
  os = $os.Caption; os_version = $os.Version; architecture = $os.OSArchitecture
  processor = $cpu.Name; cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors
  ram_total_bytes = $machine.TotalPhysicalMemory
  ram_installed_bytes = $installedRam
  ram_free_bytes = ([int64]$os.FreePhysicalMemory * 1024)
  session_zero = $sessionZero
  admin_token = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} | ConvertTo-Json -Depth 4 -Compress
`,
  storage_check: PREFIX + `
$volumes = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' |
  Select-Object -First 32 | ForEach-Object { [pscustomobject]@{
    drive = $_.DeviceID; total_bytes = $_.Size; free_bytes = $_.FreeSpace } })
$physical = @()
$diskStatus = 'unavailable'
try {
  $physical = @(Get-PhysicalDisk -ErrorAction Stop | Select-Object -First 16 |
    ForEach-Object { [pscustomobject]@{ bus_type = $_.BusType.ToString();
      media_type = $_.MediaType.ToString(); size_bytes = $_.Size } })
  $diskStatus = 'ok'
} catch { $diskStatus = 'unavailable' }
[pscustomobject]@{ fixed_volumes = $volumes; physical_disks = $physical;
  physical_disks_status = $diskStatus } | ConvertTo-Json -Depth 5 -Compress
`,
  runtime_check: PREFIX + `
$uninstallPaths = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')
$installed = @(Get-ItemProperty -Path $uninstallPaths -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName -match '(?i)^Strata(?:[ \\-]|$)' } |
  Select-Object -First 12 | ForEach-Object {
    [pscustomobject]@{ name = $_.DisplayName; version = $_.DisplayVersion } })
$running = @(Get-Process -Name 'strata','strata-server' -ErrorAction SilentlyContinue |
  Select-Object -First 20 | ForEach-Object { [pscustomobject]@{
    name = $_.ProcessName; pid = $_.Id } })
[pscustomobject]@{ machine_installs = $installed; running_processes = $running } |
  ConvertTo-Json -Depth 5 -Compress
`,
  pc_full_audit: PREFIX + `
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$machine = Get-CimInstance Win32_ComputerSystem
$installedRam = $null
try {
  $ramModules = @(Get-CimInstance -ClassName Win32_PhysicalMemory -ErrorAction Stop)
  if ($ramModules.Count -gt 0 -and $ramModules.Count -le 32) {
    $installedRam = [decimal]0
    foreach ($module in $ramModules) {
      $capacity = [decimal]$module.Capacity
      if ($capacity -le 0) { throw 'invalid_module_capacity' }
      $installedRam += $capacity
    }
    $installedRam = [int64]$installedRam
  }
} catch { $installedRam = $null }
$memory = $null
try { $memory = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction Stop } catch {}
$pagefiles = @()
try { $pagefiles = @(Get-CimInstance Win32_PageFileUsage -ErrorAction Stop | Select-Object -First 8 |
  ForEach-Object { [pscustomobject]@{ allocated_mb=$_.AllocatedBaseSize; used_mb=$_.CurrentUsage } }) } catch {}
$pending = $null
$pendingSources = @()
try {
  if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending') {
    $pendingSources += 'component_based_servicing'
  }
  if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') {
    $pendingSources += 'windows_update'
  }
  $rename = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue)
  if ($null -ne $rename) { $pendingSources += 'pending_file_rename' }
  $pending = $pendingSources.Count -gt 0
} catch { $pending = $null; $pendingSources = @() }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
[pscustomobject]@{
  os=$os.Caption; os_version=$os.Version; os_build=$os.BuildNumber; architecture=$os.OSArchitecture
  processor=$cpu.Name; cores=$cpu.NumberOfCores; threads=$cpu.NumberOfLogicalProcessors
  ram_total_bytes=$machine.TotalPhysicalMemory; ram_free_bytes=([int64]$os.FreePhysicalMemory * 1024)
  ram_installed_bytes=$installedRam
  committed_bytes=$(if ($memory) { $memory.CommittedBytes } else { $null })
  commit_limit_bytes=$(if ($memory) { $memory.CommitLimit } else { $null })
  pagefiles=$pagefiles; pending_reboot=$pending; pending_reboot_sources=$pendingSources
  session_zero=([System.Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0)
  admin_token=$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} | ConvertTo-Json -Depth 5 -Compress
`,
  pc_gpu_audit: PREFIX + `
$drivers = @()
try {
  $drivers = @(Get-CimInstance Win32_VideoController -ErrorAction Stop | Select-Object -First 8 |
    ForEach-Object { [pscustomobject]@{ name=$_.Name; driver_version=$_.DriverVersion; signed=$null } })
} catch {}
[pscustomobject]@{ display_drivers=$drivers } | ConvertTo-Json -Depth 4 -Compress
`,
  pc_storage_audit: PREFIX + `
$volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object -First 32 |
  ForEach-Object {
    [pscustomobject]@{ drive=$_.DeviceID; total_bytes=$_.Size; free_bytes=$_.FreeSpace
      filesystem=$_.FileSystem }
  })
[pscustomobject]@{ volumes=$volumes } | ConvertTo-Json -Depth 5 -Compress
`,
  // Physical mapping is optional and deliberately isolated. Some Windows
  // storage providers can hang on Get-Partition/Get-Disk; never lose the
  // already observed volume/free-space data because of that slow provider.
  pc_storage_mapping: PREFIX + `
$parts = @(Get-Partition -ErrorAction Stop | Where-Object { $_.DriveLetter -match '^[A-Za-z]$' } | Select-Object -First 32)
$mapped = @($parts | ForEach-Object {
  $disk = Get-Disk -Number $_.DiskNumber -ErrorAction Stop
  if ($disk -and $disk.BusType) {
    [pscustomobject]@{ drive=(([string]$_.DriveLetter).ToUpperInvariant() + ':'); disk_number=$disk.Number
      bus_type=$disk.BusType.ToString(); disk_health=$(if ($disk.HealthStatus) { $disk.HealthStatus.ToString() } else { $null })
      mapping_verified=$true }
  }
})
[pscustomobject]@{ volumes=$mapped } | ConvertTo-Json -Depth 4 -Compress
`,
  pc_memory_audit: PREFIX + `
$os = Get-CimInstance Win32_OperatingSystem
$memory = $null
try { $memory = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction Stop } catch {}
$processes = @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 20 |
  ForEach-Object { [pscustomobject]@{ name=$_.ProcessName; pid=$_.Id; working_set_bytes=$_.WorkingSet64 } })
[pscustomobject]@{
  ram_total_bytes=([int64]$os.TotalVisibleMemorySize * 1024)
  ram_free_bytes=([int64]$os.FreePhysicalMemory * 1024)
  committed_bytes=$(if ($memory) { $memory.CommittedBytes } else { $null })
  commit_limit_bytes=$(if ($memory) { $memory.CommitLimit } else { $null })
  processes=$processes
} | ConvertTo-Json -Depth 5 -Compress
`,
  pc_install_diagnostics: PREFIX + `
$names = @('KTKQwenMCP','KTKQwenTunnel','KTKQwenUpdater')
$services = @($names | ForEach-Object {
  $service = Get-Service -Name $_ -ErrorAction SilentlyContinue
  if ($service) { [pscustomobject]@{ name=$service.Name; status=$service.Status.ToString()
    start_type=$service.StartType.ToString() } }
})
$pending = $null
$pendingSources = @()
try {
  if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending') {
    $pendingSources += 'component_based_servicing'
  }
  if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') {
    $pendingSources += 'windows_update'
  }
  $rename = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue
  if ($null -ne $rename) { $pendingSources += 'pending_file_rename' }
  $pending = $pendingSources.Count -gt 0
} catch { $pending = $null; $pendingSources = @() }
$mcpDirectory = $null
$cudaDriverDll = $null
try {
  $mcpDirectory = Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'KTK\\QwenMCP') -PathType Container
  $cudaDriverDll = Test-Path -LiteralPath (Join-Path $env:SystemRoot 'System32\\nvcuda.dll') -PathType Leaf
} catch {}
$strataProcesses = @(Get-Process -Name 'strata','strata-server' -ErrorAction SilentlyContinue |
  Select-Object -First 8 | ForEach-Object { [pscustomobject]@{ name=$_.ProcessName; pid=$_.Id } })
$updaterStatus = $null
try {
  $updaterPath = Join-Path $env:ProgramData 'KTK\\Updater\\status.json'
  $item = Get-Item -LiteralPath $updaterPath -ErrorAction SilentlyContinue
  if ($item -and $item.Length -gt 0 -and $item.Length -le 8192) {
    $state = Get-Content -LiteralPath $updaterPath -Raw -ErrorAction Stop | ConvertFrom-Json
    $updaterStatus = [pscustomobject]@{ status=$state.status; version=$state.version; code=$state.code }
  }
} catch {}
$runnerSync = $null
try {
  $runnerPath = Join-Path $env:ProgramData 'KTK\\QwenMCP\\state\\user-runner-sync.json'
  $runnerFile = Get-Item -LiteralPath $runnerPath -ErrorAction SilentlyContinue
  if ($runnerFile -and $runnerFile.Length -gt 0 -and $runnerFile.Length -le 8192 -and
      ($runnerFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
    $state = Get-Content -LiteralPath $runnerPath -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($state.schema -eq 1) {
      $runnerSync = [pscustomobject]@{ code=$state.code; version=$state.version; at=$state.at
        task_state=$state.task_state; task_last_result=$state.task_last_result
        task_last_run_utc=$state.task_last_run_utc
        mobile_acl=$(if ($state.PSObject.Properties['mobile_acl']) { $state.mobile_acl } else { $null }) }
    }
  }
} catch {}
$systemTaskDiag = $null
try {
  # Produced only by the verified SYSTEM release child. The KTK public folder
  # is Users-read-only; this service never writes to it or reads user logs.
  $taskDiagPath = Join-Path $env:ProgramData 'KTK\\Updater\\public\\user-task-diagnostic.json'
  $taskDiagItem = Get-Item -LiteralPath $taskDiagPath -ErrorAction SilentlyContinue
  if ($taskDiagItem -and $taskDiagItem.Length -gt 0 -and $taskDiagItem.Length -le 2048 -and
      ($taskDiagItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
    $receipt = Get-Content -LiteralPath $taskDiagPath -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($receipt.schema -eq 1) {
      $systemTaskDiag = [pscustomobject]@{ version=$receipt.version; at=$receipt.at
        task_check=$receipt.task_check; task_state=$receipt.task_state
        task_binary_present=$receipt.task_binary_present; task_entry_present=$receipt.task_entry_present
        task_last_info=$receipt.task_last_info; task_last_result=$receipt.task_last_result
        task_last_run_utc=$receipt.task_last_run_utc; task_events=$receipt.task_events
        task_event_id=$receipt.task_event_id; task_event_utc=$receipt.task_event_utc
        task_event_result=$receipt.task_event_result; local_ai=$receipt.local_ai }
    }
  }
} catch {}
$updaterUpgrade = $null
try {
  $upgradeFile = Join-Path $env:ProgramData 'KTK\\Updater\\public\\updater-upgrade.json'
  $upgradeItem = Get-Item -LiteralPath $upgradeFile -ErrorAction SilentlyContinue
  if ($upgradeItem -and $upgradeItem.Length -gt 0 -and $upgradeItem.Length -le 2048 -and
      ($upgradeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
    $receipt = Get-Content -LiteralPath $upgradeFile -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($receipt.schema -eq 1) {
      $updaterUpgrade = [pscustomobject]@{ version=$receipt.version; at=$receipt.at
        status=$receipt.status; code=$receipt.code; integrity_checks=$receipt.integrity_checks }
    }
  }
} catch {}
$updaterUpgradeRegistration = $null
try {
  $registrationFile = Join-Path $env:ProgramData 'KTK\\Updater\\public\\updater-upgrade-registration.json'
  $registrationItem = Get-Item -LiteralPath $registrationFile -ErrorAction SilentlyContinue
  if ($registrationItem -and $registrationItem.Length -gt 0 -and $registrationItem.Length -le 2048 -and
      ($registrationItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
    $receipt = Get-Content -LiteralPath $registrationFile -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($receipt.schema -eq 1) {
      $updaterUpgradeRegistration = [pscustomobject]@{ version=$receipt.version; at=$receipt.at
        status=$receipt.status; code=$receipt.code }
    }
  }
} catch {}
$updaterReceiptProbe = [ordered]@{ registration='unknown'; completion='unknown' }
function Test-KTKFixedUpgradeReceipt([string]$Name) {
  # Two hardcoded KTK-owned filenames only. No caller-provided paths or logs.
  $file = Join-Path $env:ProgramData ('KTK\\Updater\\public\\' + $Name)
  try {
    $item = Get-Item -LiteralPath $file -ErrorAction Stop
    if (-not $item.PSIsContainer -and $item.Length -gt 0 -and $item.Length -le 2048 -and
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
      try {
        $value = Get-Content -LiteralPath $file -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($value.schema -eq 1 -and $value.version -cmatch '^0\\.18\\.[1-9][0-9]{0,3}$' -and
            $value.status -in @('attempted','scheduled','started','failed','diagnosed','upgraded')) { return 'readable_valid' }
        return 'invalid_schema'
      } catch { return 'unreadable_or_invalid' }
    }
    return 'untrusted_or_size'
  } catch {
    if ([string]$_.FullyQualifiedErrorId -match 'PathNotFound|ItemNotFound|NoMatching') { return 'missing' }
    return 'unavailable'
  }
}
$updaterReceiptProbe.registration = Test-KTKFixedUpgradeReceipt 'updater-upgrade-registration.json'
$updaterReceiptProbe.completion = Test-KTKFixedUpgradeReceipt 'updater-upgrade.json'
[pscustomobject]@{ services=$services; pending_reboot=$pending; pending_reboot_sources=$pendingSources
  mcp_directory_exists=$mcpDirectory; cuda_driver_dll_present=$cudaDriverDll
  strata_processes=$strataProcesses; updater_status=$updaterStatus; user_runner_sync=$runnerSync
  system_task_diagnostic=$systemTaskDiag; updater_upgrade=$updaterUpgrade
  updater_upgrade_registration=$updaterUpgradeRegistration
  updater_receipt_probe=$updaterReceiptProbe } |
  ConvertTo-Json -Depth 5 -Compress
`,
  // Task Scheduler may block for tens of seconds on some Windows machines.
  // Treat this metadata as an optional, separately timed read-only source.
  pc_user_task_status: PREFIX + `
$taskStatus = 'unknown'
try {
  $task = Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -ErrorAction SilentlyContinue
  if ($task) { $taskStatus = $task.State.ToString() } else { $taskStatus = 'not_found' }
} catch {}
# LocalService may not enumerate another user's task. Look only for the fixed
# KTK task in a bounded, read-only Scheduler event sample. Do not return event
# XML, messages, user identities, paths, or arbitrary task names.
$out = [ordered]@{ user_task_status=$taskStatus; task_event_state='none' }
try {
  $filter=@{LogName='Microsoft-Windows-TaskScheduler/Operational';Id=@(100,101,102,103,200,201,203);StartTime=(Get-Date).AddHours(-6)}
  foreach ($event in @(Get-WinEvent -FilterHashtable $filter -MaxEvents 100 -ErrorAction Stop)) {
    $data=@{}
    foreach ($field in @(([xml]$event.ToXml()).Event.EventData.Data)) {
      if ($field.Name -in @('TaskName','ResultCode','ErrorCode')) { $data[[string]$field.Name]=[string]$field.'#text' }
    }
    if ($data.TaskName -cne '\\KTKQwenUserUpdater') { continue }
    $out.task_event_state='found'
    $out.task_event_id=[int]$event.Id
    $out.task_event_utc=$event.TimeCreated.ToUniversalTime().ToString('o')
    $code=[string]$(if ($data.ContainsKey('ResultCode')) { $data.ResultCode } else { $data.ErrorCode })
    if ($code -cmatch '^0x[0-9A-Fa-f]{1,8}$') { $out.task_event_result=[Convert]::ToInt64($code.Substring(2),16) }
    elseif ($code -cmatch '^\\d{1,10}$' -and [long]$code -le 4294967295) { $out.task_event_result=[long]$code }
    break
  }
} catch { $out.task_event_state='unavailable' }
[pscustomobject]$out | ConvertTo-Json -Depth 3 -Compress
`,
  // Separate 9-second read-only task probe: a stalled Scheduler RPC must NOT
  // fail the primary machine/file diagnostics or any KTK service.
  mobile_setup_status: PREFIX + `
$root = Join-Path $env:ProgramFiles 'KTK\\QwenMCP'
$out = [ordered]@{
  package_files_present=$null; task_state='unavailable'; task_configuration_matches=$null
  task_last_result=$null; port_state='unavailable'
}
try {
  $required = @('Provision-KTKMobileKey.ps1','Sync-KTKMobileKey.ps1','Configure-KTKMobileStartup.ps1',
    'Verify-KTKPackage.ps1','bin\\node.exe','runtime\\mobile-panel\\launcher.mjs',
    'runtime\\mobile-chat-origin.mjs','runtime\\mobile-chat-store.mjs')
  $out.package_files_present = $true
  foreach ($relative in $required) {
    $item = Get-Item -LiteralPath (Join-Path $root $relative) -Force -ErrorAction Stop
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      $out.package_files_present = $false
      break
    }
  }
} catch {
  if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { $out.package_files_present = $false }
  else { $out.package_files_present = $null }
}
try {
  $task = Get-ScheduledTask -TaskName 'KTKQwenMobilePanel' -TaskPath '\\' -ErrorAction Stop
  $state = [string]$task.State
  if ($state -in @('Ready','Running','Queued','Disabled')) { $out.task_state = $state }
  $releaseRoot = Join-Path $env:ProgramData 'KTK\\Updater\\public\\release-0.18.67'
  $taskRoot = $root
  if ([string]$task.Actions[0].WorkingDirectory -ceq $releaseRoot) { $taskRoot = $releaseRoot }
  $node = Join-Path $taskRoot 'bin\\node.exe'
  $entry = Join-Path $taskRoot 'runtime\\mobile-panel\\launcher.mjs'
  $expected = '"' + $entry + '"'
  $out.task_configuration_matches = (@($task.Actions).Count -eq 1 -and
    [string]$task.Actions[0].Execute -ceq $node -and
    [string]$task.Actions[0].Arguments -ceq $expected -and
    [string]$task.Actions[0].WorkingDirectory -ceq $taskRoot -and
    [string]$task.Principal.LogonType -eq 'Interactive' -and
    [string]$task.Principal.RunLevel -eq 'Limited' -and
    [string]$task.Settings.ExecutionTimeLimit -ceq 'PT0S')
  try {
    $info = Get-ScheduledTaskInfo -TaskName 'KTKQwenMobilePanel' -TaskPath '\\' -ErrorAction Stop
    $out.task_last_result = [long]$info.LastTaskResult
  } catch {}
} catch {
  if ([string]$_.FullyQualifiedErrorId -match 'NoMatchingMSFT_ScheduledTaskObjectsFound|ObjectNotFound') {
    $out.task_state = 'not_found'
  }
}
try {
  # Enumerate listener metadata only; never connect to or start a process.
  $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -eq 18767 })
  if ($listeners.Count -eq 0) { $out.port_state = 'not_listening' }
  elseif (@($listeners | Where-Object { $_.LocalAddress -ne '127.0.0.1' }).Count -gt 0) { $out.port_state = 'unexpected_bind' }
  else { $out.port_state = 'loopback_listening' }
} catch {}
[pscustomobject]$out | ConvertTo-Json -Compress
`,
  pc_oneshot_task_status: PREFIX + `
$out = [ordered]@{ state='unknown'; last_result=$null }
try {
  $task = Get-ScheduledTask -TaskName 'KTKQwenUpdaterUpgradeOnce040' -TaskPath '\\' -ErrorAction Stop
  $state = [string]$task.State
  $out.state = $(if ($state -in @('Ready','Running','Queued','Disabled')) { $state } else { 'unavailable' })
  try {
    $info = Get-ScheduledTaskInfo -TaskName 'KTKQwenUpdaterUpgradeOnce040' -TaskPath '\\' -ErrorAction Stop
    $out.last_result = [long]$info.LastTaskResult
  } catch {}
} catch {
  if ([string]$_.FullyQualifiedErrorId -match 'NoMatchingMSFT_ScheduledTaskObjectsFound|ObjectNotFound') {
    $out.state = 'not_found'
  } else { $out.state = 'unavailable' }
}
[pscustomobject]$out | ConvertTo-Json -Compress
`,
});

function validate(name, args) {
  if (!isRecord(args)) throw safeError("invalid_arguments");
  const keys = Object.keys(args);
  if (["local_ai_acceptance_prepare", "local_ai_acceptance_status", "local_ai_runtime_diagnostics"].includes(name)) {
    if (keys.length) throw safeError("invalid_arguments");
    return {};
  }
  if (name === "mobile_setup_prepare") return validateMobileSetupPreview(args);
  if (name === "mobile_setup_run") return validateMobileSetupConfirmation(args);
  if (name === "mobile_setup_job_status") { if (keys.length) throw safeError("invalid_arguments"); return {}; }
  if (name === "local_ai_acceptance_run") return validateAcceptanceConfirmation(args);
  if (["system_info", "system_monitor", "admin_status", "pc_preflight", "storage_check", "runtime_check", "installation_plan", "pc_full_audit", "pc_gpu_audit", "pc_storage_audit", "pc_storage_mapping", "pc_memory_audit", "pc_install_diagnostics", "pc_user_task_status", "pc_oneshot_task_status", "mobile_setup_status", "pc_readiness_report", "pc_performance_advice", "pc_maintenance_status", "local_ai_install_status", "local_ai_health", "model_status", "update_status", "update_resume"].includes(name)) {
    if (keys.length) throw safeError("invalid_arguments");
    return {};
  }
  if (name === "process_list") {
    if (keys.some(key => !["name", "limit"].includes(key))) throw safeError("invalid_arguments");
    if (args.name !== undefined && (typeof args.name !== "string" || !SAFE_NAME.test(args.name))) throw safeError("invalid_arguments");
    if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50)) throw safeError("invalid_arguments");
    return { name: args.name ?? null, limit: args.limit ?? 20 };
  }
  if (name === "service_status" || name === "app_status") {
    if (keys.length !== 1 || keys[0] !== "name" || typeof args.name !== "string" || !SAFE_NAME.test(args.name)) throw safeError("invalid_arguments");
    return { name: args.name };
  }
  if (name === "file_read") {
    if (keys.length !== 1 || keys[0] !== "path" || typeof args.path !== "string" || args.path.length < 1 || args.path.length > 1024 || args.path.includes("\0")) throw safeError("invalid_arguments");
    return { path: args.path };
  }
  if (name === "update_apply") return validateUpdateOffer(args);
  if (name === "pc_maintenance_preview") return validateMaintenancePreview(args);
  if (name === "pc_maintenance_apply") return validateMaintenanceApply(args);
  if (name === "local_ai_install_prepare") return validateLocalAiPrepare(args);
  if (["local_ai_install_resume", "local_ai_repair"].includes(name)) return validateLocalAiConfirm(args);
  throw safeError("unknown_tool");
}

export async function runPowerShellQuery(name, args, { platform = process.platform, invoke = execFileAsync } = {}) {
  if (!Object.hasOwn(SCRIPTS, name)) throw safeError("unknown_tool");
  if (platform !== "win32") throw safeError("windows_unavailable");
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const exe = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = Buffer.from(SCRIPTS[name], "utf16le").toString("base64");
  // Child inherits no OAuth token, device identity path, or unrelated secrets.
  const env = {
    SystemRoot: systemRoot,
    WINDIR: process.env.WINDIR ?? systemRoot,
    PSModulePath: process.env.PSModulePath ?? "",
    COMPUTERNAME: process.env.COMPUTERNAME ?? "",
    ProgramFiles: process.env.ProgramFiles ?? path.win32.join(path.win32.parse(systemRoot).root, "Program Files"),
    ProgramData: process.env.ProgramData ?? path.win32.join(path.win32.parse(systemRoot).root, "ProgramData"),
    PATH: [path.win32.join(systemRoot, "System32"), systemRoot, path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0")].join(";"),
    QWEN_MCP_ARGS_B64: Buffer.from(JSON.stringify(args), "utf8").toString("base64"),
  };
  let result;
  try {
    result = await invoke(exe, ["-NoProfile", "-NonInteractive", "-NoLogo", "-EncodedCommand", script], {
      windowsHide: true, shell: false, timeout: ["pc_storage_mapping", "pc_user_task_status", "pc_oneshot_task_status", "mobile_setup_status"].includes(name) ? 9000 : name === "system_monitor" ? 12000 : ["pc_full_audit", "pc_gpu_audit", "pc_storage_audit", "pc_memory_audit", "pc_install_diagnostics"].includes(name) ? 30000 : 8000, maxBuffer: MAX_TEXT, encoding: "utf8", env,
    });
  } catch { throw safeError("powershell_unavailable"); }
  if (typeof result.stdout !== "string" || Buffer.byteLength(result.stdout, "utf8") > MAX_TEXT) throw safeError("powershell_unavailable");
  try { return JSON.parse(result.stdout.replace(/^\uFEFF/, "").trim()); }
  catch { throw safeError("powershell_unavailable"); }
}

const DEFINITIONS = Object.freeze({
  admin_status: {
    name: "admin_status", description: "Read the local Windows MCP version, Windows service state, and pending installer/recovery capabilities. Does not change anything.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  system_info: {
    name: "system_info", description: "Read Windows version, processor, core count and installed RAM. No changes.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  system_monitor: {
    name: "system_monitor", description: "Read current CPU load, RAM usage, fixed-volume free space, recent System event IDs, and NVIDIA GPU/VRAM/temperature when supported. Missing sensors are reported as unavailable.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_preflight: {
    name: "pc_preflight", description: "Read Windows, CPU, RAM, NVIDIA GPU and driver facts for the SC117 125B local model; report unknown capability checks honestly. No installation.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  storage_check: {
    name: "storage_check", description: "Read free space on fixed Windows volumes and available physical disk bus/media inventory. Does not guess a volume-to-NVMe mapping or write files.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  runtime_check: {
    name: "runtime_check", description: "Read machine-wide Strata installation registry entries, running process names and NVIDIA driver; per-user installs and CUDA execution are not verified.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  installation_plan: {
    name: "installation_plan", description: "Generate a read-only SC117 IQ3_XXS + Strata setup plan from fresh hardware, storage and runtime observations. No downloads, installation or launch.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_full_audit: {
    name: "pc_full_audit", description: "Read Windows 11 version/build, CPU, physical/committed RAM, pagefile, reboot-pending markers and execution context. CPU instruction support is not tested.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_gpu_audit: {
    name: "pc_gpu_audit", description: "Read NVIDIA GPU/VRAM/driver/temperature telemetry and Windows display driver metadata. CUDA execution is NOT verified; unknowns remain unknown.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_storage_audit: {
    name: "pc_storage_audit", description: "Read fixed volumes, filesystems, free space and verified partition-to-disk bus mapping when available; never invent an NVMe mapping.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_memory_audit: {
    name: "pc_memory_audit", description: "Read RAM pressure, 20 bounded process working sets and GPU memory statistics. Never stops processes or clears caches.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_install_diagnostics: {
    name: "pc_install_diagnostics", description: "Read fixed KTK service/task/update status, installed directory, Strata process names, driver DLL and pending-reboot metadata. Per-user Strata, logs and CUDA execution stay unknown. Never repairs or installs.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_readiness_report: {
    name: "pc_readiness_report", description: "Combine fresh read-only Windows 11, NVIDIA, NVMe, RAM and KTK diagnostics into blockers, next actions and unknowns. No model download or execution.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  mobile_setup_status: {
    name: "mobile_setup_status", description: "Read only fixed mobile package file presence, scheduled-task metadata and loopback port 18767. Does not read keys or start tasks; original-user ACL, live inference, and listener identity are not verified.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_performance_advice: {
    name: "pc_performance_advice", description: "Read-only Windows 11 RAM/VRAM pressure and conservative performance recommendations. Never clears RAM, resets GPU, disables apps, changes power settings or starts the local AI model.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  pc_maintenance_preview: {
    name: "pc_maintenance_preview", description: "Read-only preview of fixed verified KTK-only service startup/rollback and reversible HMAC-owned stale updater staging quarantine/restore. No Windows PC prompts, arbitrary paths or model operations. Quarantine never frees disk space.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["start_ktk_tunnel", "rollback_ktk_tunnel", "enable_ktk_tunnel_autostart", "rollback_ktk_tunnel_autostart", "enable_ktk_mcp_autostart", "rollback_ktk_mcp_autostart", "enable_ktk_updater_autostart", "rollback_ktk_updater_autostart", "quarantine_ktk_staging", "restore_ktk_staging"] } }, required: ["action"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
  },
  pc_maintenance_apply: {
    name: "pc_maintenance_apply", description: "Apply one recently previewed fixed KTK-only service/autostart or reversible updater-staging operation after separate explicit OWNER confirmation in chat. Runs via restricted SYSTEM updater without local PC approval. Cannot execute arbitrary commands, remove files or start model.",
    inputSchema: { type: "object", properties: { plan_id: { type: "string", pattern: "^[a-f0-9]{32}$" }, confirmation: { type: "string", pattern: "^CONFIRM KTK MAINTENANCE [a-f0-9]{32}$" } }, required: ["plan_id", "confirmation"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  pc_maintenance_status: {
    name: "pc_maintenance_status", description: "Read KTK-only maintenance receipt status and whether the most recent confirmed service/staging operation can be rolled back. No PC modifications.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  local_ai_install_status: {
    name: "local_ai_install_status", description: "Read fixed user-task and approved SC117 preparation status. Unknown/unverified data is never called installed. Never downloads or loads the model.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  local_ai_health: {
    name: "local_ai_health", description: "Read-only Strata/SC117 installer health: task trust and preparation status. No CUDA inference or model startup.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  model_status: {
    name: "model_status", description: "Read-only local model lifecycle state; until the button-only lifecycle controller (stage 4) is installed, loading state remains unknown, not invented.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  local_ai_install_prepare: {
    name: "local_ai_install_prepare", description: "Read-only owner-confirmable plan for pinned Strata v0.2.17 and SC117 IQ3_XXS preparation or repair in the original Windows user's task. No GPU inference, model load or PC dialogs.",
    inputSchema: { type: "object", properties: { operation: { type: "string", enum: ["prepare", "repair"] } }, required: ["operation"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
  },
  local_ai_install_resume: {
    name: "local_ai_install_resume", description: "One-shot owner-chat confirmed scheduling of pinned Strata/SC117 download+pack into the verified interactive KTK user task. Never runs inference or loads the model; 77 GB may download.",
    inputSchema: { type: "object", properties: { plan_id: { type: "string", pattern: "^[a-f0-9]{32}$" }, confirmation: { type: "string", pattern: "^CONFIRM KTK LOCAL AI [a-f0-9]{32}$" } }, required: ["plan_id", "confirmation"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  local_ai_repair: {
    name: "local_ai_repair", description: "Separate one-shot owner-chat confirmed, fixed per-user KTK Strata repair and SC117 partial-resume job. No arbitrary path/process and no model activation.",
    inputSchema: { type: "object", properties: { plan_id: { type: "string", pattern: "^[a-f0-9]{32}$" }, confirmation: { type: "string", pattern: "^CONFIRM KTK LOCAL AI [a-f0-9]{32}$" } }, required: ["plan_id", "confirmation"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  mobile_setup_prepare: {
    name: "mobile_setup_prepare", description: "Plan one fixed original-user mobile action, including public-key pairing preparation or import of a sealed envelope. No plaintext key, no model load or Cloudflare changes. Separate owner approval required.",
    inputSchema: { type: "object", properties: { operation: { type: "string", enum: ["inspect_key", "provision_key", "start_listener", "pairing_prepare", "pairing_import"] }, pairing: { type: "object", properties: { pairing_id: { type: "string", pattern: "^[a-f0-9]{48}$" }, ciphertext: { type: "string", pattern: "^[A-Za-z0-9_-]{512}$" } }, required: ["pairing_id", "ciphertext"], additionalProperties: false } }, required: ["operation"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
  },
  mobile_setup_run: {
    name: "mobile_setup_run", description: "Queue exactly the mobile action from a fresh owner-confirmed plan in the fixed original-user task. No credentials, command or path accepted; no model load. Queued does not mean completed.",
    inputSchema: { type: "object", properties: { plan_id: { type: "string", pattern: "^[a-f0-9]{32}$" }, confirmation: { type: "string", pattern: "^CONFIRM KTK MOBILE SETUP [a-f0-9]{32}$" } }, required: ["plan_id", "confirmation"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  mobile_setup_job_status: {
    name: "mobile_setup_job_status", description: "Read the correlated original-user mobile setup job receipt. No key values, sync proof or independent listener identity. Does not start a task.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  local_ai_acceptance_prepare: {
    name: "local_ai_acceptance_prepare", description: "Read-only plan for separately owner-approved CUDA inference and two manual local-chat load/generate/unload acceptance cycles. Does not start a model.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
  },
  local_ai_acceptance_run: {
    name: "local_ai_acceptance_run", description: "After explicit one-shot OWNER chat approval, run the fixed CUDA and two-cycle local-chat acceptance in the original limited user task. Rehash pinned files, generate real answers and stop owned runtimes. Never runs from startup, repair or update. No commands, paths or prompts accepted.",
    inputSchema: { type: "object", properties: { plan_id: { type: "string", pattern: "^[a-f0-9]{32}$" }, confirmation: { type: "string", pattern: "^CONFIRM KTK CUDA ACCEPTANCE [a-f0-9]{32}$" } }, required: ["plan_id", "confirmation"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  local_ai_acceptance_status: {
    name: "local_ai_acceptance_status", description: "Read the bounded original-user CUDA/manual-chat acceptance report, attempt, actual test answers and stopped result. Historical user-task evidence; independent verification remains false. Never starts a model.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  local_ai_runtime_diagnostics: {
    name: "local_ai_runtime_diagnostics", description: "Run fixed runtime status, serve --plan, component verification and bounded log signatures in the original limited user task. No model start/load/generation/stop, repair or download. Takes no commands, paths or prompts. Read results with local_ai_acceptance_status.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  process_list: {
    name: "process_list", description: "List at most 50 Windows processes (optional exact process name). No command lines or secrets.",
    inputSchema: { type: "object", properties: {
      name: { type: "string", description: "Exact process name, no wildcard" },
      limit: { type: "integer", minimum: 1, maximum: 50 },
    }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  service_status: {
    name: "service_status", description: "Check state of one Windows service by exact service name. Read only.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  app_status: {
    name: "app_status", description: "Check whether one exact Windows process name is running. Read only.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  file_read: {
    name: "file_read", description: "Read at most 32 KiB of one small text file inside administrator-approved directories. No secrets or file writes.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  update_status: {
    name: "update_status", description: "Read the KTK-only privileged updater's last update result. No changes.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  update_apply: {
    name: "update_apply", description: "Apply one KTK MCP release from the authenticated gateway release catalog; the server substitutes exact trusted URL and SHA-256. May restart KTK services. Never accepts commands or arbitrary destinations.",
    inputSchema: { type: "object", properties: { version: { type: "string", pattern: "^0\\.18\\.[1-9][0-9]{0,3}$" } }, required: ["version"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  update_resume: {
    name: "update_resume", description: "Retry the pending verified user-scoped Strata/model phase through the registered non-elevated Windows task. Never accepts executable paths or commands.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
});

async function readAllowedFile(filePath, roots) {
  if (!path.isAbsolute(filePath) || filePath.startsWith("\\\\") || filePath.startsWith("\\\\?\\") || filePath.startsWith("\\\\.\\")) throw safeError("file_denied");
  if (!READ_EXTENSIONS.has(path.extname(filePath).toLowerCase()) || BLOCKED_NAMES.test(path.basename(filePath))) throw safeError("file_denied");
  const actual = await realpath(filePath).catch(() => { throw safeError("file_denied"); });
  const safe = await Promise.all(roots.map(async root => {
    const canonical = await realpath(root).catch(() => null);
    if (!canonical) return false;
    const relative = path.relative(canonical, actual);
    return relative !== "" && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative);
  }));
  if (!safe.some(Boolean)) throw safeError("file_denied");
  const info = await stat(actual).catch(() => { throw safeError("file_denied"); });
  if (!info.isFile() || info.size > MAX_READ) throw safeError("file_denied");
  const fd = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => { throw safeError("file_denied"); });
  try {
    const check = await fd.stat();
    if (!check.isFile() || check.size > MAX_READ || check.ino !== info.ino || check.dev !== info.dev) throw safeError("file_denied");
    return { path: filePath, content: await fd.readFile({ encoding: "utf8" }) };
  } finally { await fd.close(); }
}

export function createWindowsToolRegistry({ allowedFileRoots = [], runWindowsQuery = runPowerShellQuery, readNvidia = queryNvidiaGpus, identityConfigured = false,
  updater = callLocalUpdater, updaterKey = null } = {}) {
  if (!Array.isArray(allowedFileRoots) || allowedFileRoots.some(root => typeof root !== "string" || !path.isAbsolute(root))) throw safeError("invalid_file_roots");
  const available = ["system_info", "system_monitor", "process_list", "service_status", "app_status", "admin_status", "pc_preflight", "storage_check", "runtime_check", "installation_plan", "pc_full_audit", "pc_gpu_audit", "pc_storage_audit", "pc_memory_audit", "pc_install_diagnostics", "pc_readiness_report", "pc_performance_advice", "mobile_setup_status", ...(updaterKey ? ["mobile_setup_prepare", "mobile_setup_run", "mobile_setup_job_status", "local_ai_runtime_diagnostics", "local_ai_acceptance_prepare", "local_ai_acceptance_run", "local_ai_acceptance_status", "pc_maintenance_preview", "pc_maintenance_apply", "pc_maintenance_status", "local_ai_install_status", "local_ai_health", "model_status", "local_ai_install_prepare", "local_ai_install_resume", "local_ai_repair", "update_status", "update_apply", "update_resume"] : []), ...(allowedFileRoots.length ? ["file_read"] : [])];
  const safeGpu = async () => {
    try { return await readNvidia(); } catch { return { status: "unavailable", reason: "gpu_inventory_failed", gpus: [] }; }
  };
  const readModelCheck = async name => {
    if (name === "pc_preflight") return normalizePcPreflight(await runWindowsQuery(name, {}), await safeGpu());
    if (name === "storage_check") return normalizeStorageCheck(await runWindowsQuery(name, {}));
    if (name === "runtime_check") return normalizeRuntimeCheck(await runWindowsQuery(name, {}), await safeGpu());
    throw safeError("unknown_tool");
  };
  const readPcAudit = async name => {
    if (name === "pc_full_audit") return normalizePcFullAudit(await runWindowsQuery(name, {}));
    if (name === "pc_gpu_audit") return normalizePcGpuAudit(await runWindowsQuery(name, {}), await safeGpu());
    if (name === "pc_storage_audit") {
      const logical = await runWindowsQuery(name, {});
      let physical = null;
      try { physical = await runWindowsQuery("pc_storage_mapping", {}); } catch { /* Mapping unknown; logical capacity stays valid. */ }
      const mapping = new Map(Array.isArray(physical?.volumes) ? physical.volumes.filter(v => typeof v?.drive === "string" && /^[A-Za-z]:$/.test(v.drive)).map(v => [v.drive.toUpperCase(), v]) : []);
      return normalizePcStorageAudit({ volumes: Array.isArray(logical?.volumes) ? logical.volumes.map(v => ({ ...v,
        mapping_verified: mapping.get(v?.drive?.toUpperCase())?.mapping_verified === true,
        disk_number: mapping.get(v?.drive?.toUpperCase())?.disk_number ?? null,
        bus_type: mapping.get(v?.drive?.toUpperCase())?.bus_type ?? null,
        disk_health: mapping.get(v?.drive?.toUpperCase())?.disk_health ?? null,
      })) : null });
    }
    if (name === "pc_memory_audit") return normalizePcMemoryAudit(await runWindowsQuery(name, {}), await safeGpu());
    if (name === "pc_install_diagnostics") {
      const machine = await runWindowsQuery(name, {});
      const [task, oneShot] = await Promise.all([
        runWindowsQuery("pc_user_task_status", {}).catch(() => null),
        runWindowsQuery("pc_oneshot_task_status", {}).catch(() => null),
      ]);
      return normalizePcInstallDiagnostics({ ...machine, user_task_status: task?.user_task_status ?? machine?.user_task_status,
        task_event_state: task?.task_event_state, task_event_id: task?.task_event_id,
        task_event_utc: task?.task_event_utc, task_event_result: task?.task_event_result,
        updater_oneshot_task: oneShot ?? { state: "unavailable", last_result: null } });
    }
    throw safeError("unknown_tool");
  };
  return {
    list: () => available.map(name => structuredClone(DEFINITIONS[name])),
    has: name => available.includes(name),
    async call(name, args) {
      if (!available.includes(name)) throw safeError("unknown_tool");
      const params = validate(name, args);
      if (["mobile_setup_prepare", "mobile_setup_run", "mobile_setup_job_status"].includes(name)) {
        if (!updaterKey) throw safeError("mobile_setup_not_configured");
        const action = name === "mobile_setup_prepare" ? "mobile_setup_preview" : name === "mobile_setup_run" ? "mobile_setup_run" : "mobile_job_status";
        return updater(action, params, { keyText: updaterKey });
      }
      if (["local_ai_acceptance_prepare", "local_ai_acceptance_run", "local_ai_acceptance_status", "local_ai_runtime_diagnostics"].includes(name)) {
        if (!updaterKey) throw safeError("acceptance_not_configured");
        const action = name === "local_ai_runtime_diagnostics" ? "runtime_diagnostics" : name === "local_ai_acceptance_prepare" ? "acceptance_preview" : name === "local_ai_acceptance_run" ? "acceptance_run" : "acceptance_status";
        return updater(action, params, { keyText: updaterKey });
      }
      if (["update_status", "update_apply", "update_resume"].includes(name)) {
        if (!updaterKey) throw safeError("updater_not_configured");
        return updater(name === "update_apply" ? "update" : name === "update_resume" ? "resume" : "status", params, { keyText: updaterKey });
      }
      if (["pc_maintenance_preview", "pc_maintenance_apply", "pc_maintenance_status"].includes(name)) {
        if (!updaterKey) throw safeError("maintenance_not_configured");
        const action = name === "pc_maintenance_preview" ? "maintenance_preview" : name === "pc_maintenance_apply" ? "maintenance_apply" : "maintenance_status";
        return updater(action, params, { keyText: updaterKey });
      }
      if (["local_ai_install_status", "local_ai_health", "model_status", "local_ai_install_prepare", "local_ai_install_resume", "local_ai_repair"].includes(name)) {
        if (!updaterKey) throw safeError("local_ai_not_configured");
        const route = name === "local_ai_install_prepare" ? "local_ai_preview" : name === "local_ai_install_resume" ? "local_ai_install" :
          name === "local_ai_repair" ? "local_ai_repair" : "local_ai_status";
        return updater(route, params, { keyText: updaterKey });
      }
      if (name === "admin_status") return getAdminStatus({
        paired: identityConfigured,
        health: { status: "ready", version: WINDOWS_MCP_VERSION },
        queryService: async serviceName => runWindowsQuery("service_status", { name: serviceName }),
      });
      if (name === "file_read") return readAllowedFile(params.path, allowedFileRoots);
      if (name === "system_monitor") return collectWindowsMonitoring({ readSystem: () => runWindowsQuery(name, params), readGpu: readNvidia });
      if (["pc_preflight", "storage_check", "runtime_check"].includes(name)) return readModelCheck(name);
      if (["pc_full_audit", "pc_gpu_audit", "pc_storage_audit", "pc_memory_audit", "pc_install_diagnostics"].includes(name)) return readPcAudit(name);
      if (name === "mobile_setup_status") {
        const observed = await runWindowsQuery(name, {}).catch(() => null);
        const bool = value => typeof value === "boolean" ? value : null;
        const enumValue = (value, allowed) => allowed.includes(value) ? value : "unavailable";
        return {
          status: observed && isRecord(observed) ? "observed" : "unavailable",
          package_files_present: bool(observed?.package_files_present),
          task_state: enumValue(observed?.task_state, ["Ready", "Running", "Queued", "Disabled", "not_found"]),
          task_configuration_matches: bool(observed?.task_configuration_matches),
          task_last_result: Number.isInteger(observed?.task_last_result) && observed.task_last_result >= 0 &&
            observed.task_last_result <= 4294967295 ? observed.task_last_result : null,
          port_state: enumValue(observed?.port_state, ["not_listening", "loopback_listening", "unexpected_bind"]),
          original_user_key: "not_checked",
          package_integrity: "not_checked",
          listener_identity: "not_checked",
          inference: "not_checked",
        };
      }
      if (name === "pc_readiness_report") {
        const names = ["pc_full_audit", "pc_gpu_audit", "pc_storage_audit", "pc_memory_audit", "pc_install_diagnostics"];
        const outcomes = await Promise.allSettled(names.map(readPcAudit));
        const [full, gpu, storage, memory, install] = outcomes.map(outcome => outcome.status === "fulfilled" ? outcome.value : null);
        return buildPcReadinessReport({ full, gpu, storage, memory, install });
      }
      if (name === "pc_performance_advice") {
        const outcomes = await Promise.allSettled(["pc_full_audit", "pc_gpu_audit", "pc_memory_audit"].map(readPcAudit));
        const [full, gpu, memory] = outcomes.map(outcome => outcome.status === "fulfilled" ? outcome.value : null);
        return buildPcPerformanceRecommendations({ full, gpu, memory });
      }
      if (name === "installation_plan") {
        // Fail individual observations closed, rather than presenting a partial
        // inventory as proof that a machine is suitable for installation.
        const outcomes = await Promise.allSettled([readModelCheck("pc_preflight"), readModelCheck("storage_check"), readModelCheck("runtime_check")]);
        const [pc, storage, runtime] = outcomes.map(outcome => outcome.status === "fulfilled" ? outcome.value : null);
        return buildInstallationPlan({ pc, storage, runtime });
      }
      return runWindowsQuery(name, params);
    },
  };
}
