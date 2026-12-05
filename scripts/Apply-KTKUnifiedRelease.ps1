# Trusted, checksum-verified package entrypoint. Executed exclusively by the
# fixed SYSTEM update helper. MCP always; user-scoped AI only if the owner
# explicitly completed local AI acceptance and its protected opt-in is enabled.
param([Parameter(Mandatory=$true)][string]$PackagePath,
      [Parameter(Mandatory=$true)][string]$Version)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
try {
if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18') { throw 'unified_update_requires_system' }
if ($Version -cnotmatch '^0\.18\.[1-9][0-9]{0,3}$') { throw 'unified_update_version_invalid' }
# Service-only rotations, including the 0.18.42 Local AI report reader. Never enqueue
# another original-user download, even if an older opt-in marker exists.
$updaterUpgradeOnly = $Version -in @('0.18.34','0.18.35','0.18.36','0.18.38','0.18.39','0.18.40','0.18.42','0.18.46','0.18.48')
# Diagnostic-only release: update MCP's fixed read-only queries while leaving
# the resident updater, Task Scheduler and approved user/model job untouched.
$diagnosticOnly = $Version -ceq '0.18.37'
# 0.18.41 only synchronizes the existing trusted interactive task runner to
# the audited no-inference payload and retries its SAME approved repair job.
# Versions 0.18.43/44 refresh the user runner without queueing or starting work.
$userRunnerOnly = $Version -in @('0.18.41','0.18.43','0.18.44','0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')
$acceptanceRelease = $Version -in @('0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')
$rotateUpdater = $updaterUpgradeOnly -or $acceptanceRelease
# The already-installed 0.18.12 updater launches PowerShell with an explicit
# limited environment and no PATH. Repair native command lookup INSIDE the
# verified payload so a remote 0.18.12 -> 0.18.16 update can find sc.exe,
# icacls.exe and schtasks.exe without first replacing the updater service.
$windowsRoot = [string]$env:SystemRoot
if ([string]::IsNullOrWhiteSpace($windowsRoot) -or
    -not (Test-Path -LiteralPath (Join-Path $windowsRoot 'System32\sc.exe') -PathType Leaf) -or
    -not (Test-Path -LiteralPath (Join-Path $windowsRoot 'System32\icacls.exe') -PathType Leaf)) { throw 'unified_update_windows_tools_missing' }
$env:Path = (Join-Path $windowsRoot 'System32') + ';' + $windowsRoot
$env:PATHEXT = '.COM;.EXE;.BAT;.CMD'
$manifestPath = Join-Path $PackagePath 'MANIFEST.json'
& (Join-Path $PackagePath 'Verify-KTKPackage.ps1') | Out-Null
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.schema -ne 1 -or $manifest.package_version -cne $Version -or $manifest.target -cne 'windows-x64') { throw 'unified_update_manifest_invalid' }

# A user task's existence is NOT consent to download ~77 GB. A protected
# opt-in marker is written by the elevated Setup only after the local model
# passed inference acceptance. No marker (including legacy 0.18.10) means
# remote MCP-only update, never an automatic Strata/model download.
$optInFile = Join-Path $env:ProgramData 'KTK\Updater\local-ai-opt-in.json'
$doLocalAI = $false
if (Test-Path -LiteralPath $optInFile) {
    try {
        if (-not (Test-Path -LiteralPath $optInFile -PathType Leaf) -or
            ([IO.File]::GetAttributes($optInFile) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'unified_update_local_ai_marker_untrusted' }
        $acl = Get-Acl -LiteralPath $optInFile
        if (-not $acl.AreAccessRulesProtected) { throw 'unified_update_local_ai_acl_untrusted' }
        foreach ($ace in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            if ($ace.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
                $ace.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544')) { throw 'unified_update_local_ai_acl_untrusted' }
        }
        $optIn = Get-Content -LiteralPath $optInFile -Raw | ConvertFrom-Json
        if ($optIn.schema -ne 1 -or $optIn.enabled -isnot [bool]) { throw 'unified_update_local_ai_marker_invalid' }
        $doLocalAI = $optIn.enabled
    } catch {
        # A malformed, inaccessible, linked or writable opt-in can NEVER
        # authorize Strata/77-GB model work. Treat it as NO CONSENT while
        # still allowing the separately authorized MCP-only upgrade.
        $doLocalAI = $false
        Write-Output 'KTK_LOCAL_AI_OPT_IN_IGNORED_MCP_ONLY'
    }
}
if ($updaterUpgradeOnly -or $diagnosticOnly -or $userRunnerOnly) { $doLocalAI = $false }
if ($doLocalAI) {
# An untrusted/missing original-user task cannot perform model work, but does
# not prevent the independently authorized MCP-only update.
$taskName = 'KTKQwenUserUpdater'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if (-not $task -or @($task.Actions).Count -ne 1 -or
    $task.Principal.LogonType -ne 'Interactive' -or
    $task.Principal.UserId -in @('S-1-5-18','S-1-5-19','S-1-5-20') -or
    $task.Principal.UserId -match '(?i)(?:system|localservice|networkservice)$' -or
    $task.Actions[0].Execute -notmatch '(?i)\\KTK\\UserUpdater\\bin\\node\.exe$' -or
    $task.Actions[0].Arguments -notmatch '(?i)^"[A-Z]:\\[^"\r\n]+\\KTK\\UserUpdater\\Run-KTKUserUpdate\.mjs"$') {
    $doLocalAI = $false
    Write-Output 'KTK_LOCAL_AI_USER_TASK_UNTRUSTED_MCP_ONLY'
}
if ($doLocalAI) {
$expectedUserScript = Join-Path (Split-Path (Split-Path $task.Actions[0].Execute -Parent) -Parent) 'Run-KTKUserUpdate.mjs'
if ($task.Actions[0].Arguments -cne ('"' + $expectedUserScript + '"')) {
    $doLocalAI = $false
    Write-Output 'KTK_LOCAL_AI_USER_TASK_MISMATCH_MCP_ONLY'
}
}

# A remote MCP update does not replace the per-user task's installed script.
# Older copies invoke the full Local AI installer, including CUDA inference.
# Refuse to queue ANY automatic model work until the original user reruns
# Setup.exe and installs the exact audited no-inference task runner.
if ($doLocalAI) {
    $safeRunner = Join-Path $PackagePath 'Run-KTKUserUpdate.mjs'
    $runnerReady = $false
    try {
        $runnerReady = (Test-Path -LiteralPath $expectedUserScript -PathType Leaf) -and
            ([IO.File]::GetAttributes($expectedUserScript) -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and
            (Get-FileHash -LiteralPath $expectedUserScript -Algorithm SHA256).Hash -ceq
            (Get-FileHash -LiteralPath $safeRunner -Algorithm SHA256).Hash
    } catch { $runnerReady = $false }
    if (-not $runnerReady) {
        $doLocalAI = $false
        Write-Output 'KTK_LOCAL_AI_USER_RUNNER_NEEDS_SETUP_MCP_ONLY'
    }
}

}
$public = $null
$release = $null
# The KTK-only one-shot must stage its audited script even when model work is
# deliberately disabled. Otherwise $release is undefined and no receipt exists.
if ($doLocalAI -or $rotateUpdater) {
$public = Join-Path $env:ProgramData 'KTK\Updater\public'
if (Test-Path -LiteralPath $public) {
    if (-not (Test-Path -LiteralPath $public -PathType Container) -or
        ([IO.File]::GetAttributes($public) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'unified_update_public_directory_untrusted' }
} else { New-Item -ItemType Directory -Path $public -ErrorAction Stop | Out-Null }
# No secrets here: only approved release code and its public hash/manifest.
# Users may read, but may not modify the release or its queued version.
& icacls.exe $public '/inheritance:r' '/grant:r' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'unified_update_public_acl_failed' }
$release = Join-Path $public ('release-' + $Version)
if (Test-Path -LiteralPath $release) {
    if (-not (Test-Path -LiteralPath $release -PathType Container) -or
        ([IO.File]::GetAttributes($release) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'unified_update_existing_release_untrusted' }
    $prior = Get-Content -LiteralPath (Join-Path $release 'MANIFEST.json') -Raw | ConvertFrom-Json
    if ($prior.package_version -cne $Version -or (Get-FileHash -LiteralPath (Join-Path $release 'MANIFEST.json') -Algorithm SHA256).Hash -cne
        (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash) { throw 'unified_update_release_conflict' }
    & (Join-Path $release 'Verify-KTKPackage.ps1') | Out-Null
} else {
    New-Item -ItemType Directory -Path $release -ErrorAction Stop | Out-Null
    foreach ($item in (Get-ChildItem -LiteralPath $PackagePath -Force)) {
        Copy-Item -LiteralPath $item.FullName -Destination $release -Recurse -Force -ErrorAction Stop
    }
    & (Join-Path $release 'Verify-KTKPackage.ps1') | Out-Null
    & icacls.exe $release '/T' '/C' '/inheritance:r' '/grant:r' '*S-1-5-18:F' '*S-1-5-32-544:F' '*S-1-5-32-545:RX' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'unified_update_release_acl_failed' }
}
}

# Persist the attempt BEFORE restarting MCP. An updater-child termination,
# scheduled action race or later script failure must not erase evidence that
# this exact owner-approved one-shot was about to be registered.
function Write-KTKUpgradeRegistration([hashtable]$Value) {
    try {
        $resultFile = Join-Path $public 'updater-upgrade-registration.json'
        $resultTemp = $resultFile + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
        [IO.File]::WriteAllText($resultTemp, ($Value | ConvertTo-Json -Compress))
        if (Test-Path -LiteralPath $resultFile) {
            if (-not (Test-Path -LiteralPath $resultFile -PathType Leaf) -or
                ([IO.File]::GetAttributes($resultFile) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'updater_oneshot_receipt_untrusted' }
            $resultBackup = $resultFile + '.' + [guid]::NewGuid().ToString('N') + '.bak'
            [IO.File]::Replace($resultTemp,$resultFile,$resultBackup)
            if (Test-Path -LiteralPath $resultBackup) { Remove-Item -LiteralPath $resultBackup -Force -ErrorAction Stop }
        } else { [IO.File]::Move($resultTemp,$resultFile) }
    } catch { Write-Output 'KTK_UPDATER_UPGRADE_REGISTRATION_RECEIPT_UNAVAILABLE' }
}
$upgradeRegistration = @{schema=1;version=$Version;at=[DateTime]::UtcNow.ToString('o');status='attempted';code=$null}
if ($Version -in @('0.18.36','0.18.38','0.18.39','0.18.40','0.18.42','0.18.45','0.18.46','0.18.47','0.18.48','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')) { Write-KTKUpgradeRegistration $upgradeRegistration }

# The live MCP transaction always gets its normal health gate and rollback.
# The mobile handoff must succeed first. After MCP has advanced, the same
# release cannot be reapplied to finish a deferred handoff.
$preflightMobileHandoff = $Version -ceq '0.18.79'
if ($preflightMobileHandoff) {
    $handoffOutput = @(& (Join-Path $PackagePath 'Sync-KTKUserRunner.ps1') -PackagePath $PackagePath -Version $Version -UpdateMcpAfterMobileHandoff)
    if ($handoffOutput -notcontains 'KTK_USER_RUNNER_SYNCED') { throw 'unified_update_mobile_handoff_unverified' }
    $handoffOutput | Write-Output
} else {
    & (Join-Path $PackagePath 'Maintain-KTKMCP.ps1') -Action Update -PackagePath $PackagePath -Resume -UpdaterApproved
}

# A separately owner-confirmed Local AI job may be waiting on an obsolete
# user-owned KTK entrypoint. Update only its three fixed audited scripts from
# this already verified release, then re-run the SAME approved job attempt.
# Failure never rolls back the independently healthy MCP-only upgrade.
$runnerCode = $(if ($updaterUpgradeOnly) { 'updater_upgrade_only' } elseif ($diagnosticOnly) { 'diagnostic_only' } else { 'user_runner_unknown' })
if ($preflightMobileHandoff) { $runnerCode = 'user_runner_synced' }
elseif (-not ($updaterUpgradeOnly -or $diagnosticOnly)) { try {
    $runnerOutput = @(& (Join-Path $PackagePath 'Sync-KTKUserRunner.ps1') -PackagePath $PackagePath -Version $Version)
    if ($runnerOutput -contains 'KTK_LOCAL_AI_APPROVED_JOB_REQUEUED') { $runnerCode = 'approved_job_requeued' }
    elseif ($runnerOutput -contains 'KTK_LOCAL_AI_AWAITS_USER_LOGIN') { $runnerCode = 'awaiting_user_login' }
    elseif ($runnerOutput -contains 'KTK_USER_RUNNER_NO_APPROVED_JOB') { $runnerCode = 'no_prior_approved_job' }
    elseif ($runnerOutput -contains 'KTK_USER_RUNNER_SYNCED') { $runnerCode = 'user_runner_synced' }
} catch {
    $runnerCode = [string]$_.Exception.Message
    if ($runnerCode -cnotmatch '^user_runner_[a-z_]{3,55}$') { $runnerCode = 'user_runner_sync_failed' }
    Write-Output 'KTK_USER_RUNNER_SYNC_DEFERRED'
} }
# Read-only bounded diagnostic; never disclose raw SID, SDDL, paths or account names.
function Get-KTKMobileAclDiagnostic {
    $trusted = @('S-1-5-18','S-1-5-32-544')
    $writeMask = [long]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership)
    $ktk = Join-Path $env:ProgramData 'KTK'
    $updater = Join-Path $ktk 'Updater'
    $dirs = @(@{role='ktk';path=$ktk},@{role='updater';path=$updater},@{role='public';path=(Join-Path $updater 'public')})
    $out = @()
    foreach ($dir in $dirs) {
        $record = [ordered]@{role=$dir.role;status='unavailable';owner='unknown';protected=$null;conflicts=@();truncated=$false}
        try {
            $item = Get-Item -LiteralPath $dir.path -Force -ErrorAction Stop
            if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                $record.status='untrusted_path'; $out += $record; break
            }
            $acl = Get-Acl -LiteralPath $dir.path -ErrorAction Stop
            $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
            $record.owner = $(if ($owner -ceq 'S-1-5-18') {'system'} elseif ($owner -ceq 'S-1-5-32-544') {'administrators'} else {'other'})
            $record.protected = [bool]$acl.AreAccessRulesProtected
            foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
                $mask = [long]$ace.FileSystemRights -band $writeMask
                $sid = $ace.IdentityReference.Value
                if ($ace.AccessControlType -ne 'Allow' -or $mask -eq 0 -or $sid -cin $trusted) { continue }
                if ($record.conflicts.Count -ge 4) { $record.truncated=$true; continue }
                $class = switch -Exact ($sid) {
                    'S-1-5-32-545' {'users'}
                    'S-1-5-11' {'authenticated_users'}
                    'S-1-1-0' {'everyone'}
                    'S-1-3-0' {'creator_owner'}
                    'S-1-5-19' {'local_service'}
                    'S-1-5-20' {'network_service'}
                    default {'other'}
                }
                $record.conflicts += [ordered]@{principal=$class;write_mask=$mask;inherited=[bool]$ace.IsInherited;
                    inheritance=[int]$ace.InheritanceFlags;propagation=[int]$ace.PropagationFlags}
            }
            $record.status='observed'
        } catch { $record.status='unavailable'; $record.conflicts=@(); $record.truncated=$false }
        $out += $record
    }
    return $out
}

# One bounded, non-secret status for the LocalService diagnostic reader. The
# old resident SYSTEM updater cannot expose new fields until it is restarted.
# Reporting is optional and never blocks a successful MCP transaction.
try {
    $reportPath = Join-Path $env:ProgramData 'KTK\QwenMCP\state\user-runner-sync.json'
    $reportRoot = Split-Path -Parent $reportPath
    if (-not (Test-Path -LiteralPath $reportRoot -PathType Container) -or
        ([IO.File]::GetAttributes($reportRoot) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_report_directory_untrusted' }
    $report = @{schema=1;code=$runnerCode;version=$Version;at=[DateTime]::UtcNow.ToString('o')}
    if ($Version -in @('0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')) { $report.mobile_acl = @(Get-KTKMobileAclDiagnostic) }
    try {
        if ($runnerCode -eq 'approved_job_requeued') { Start-Sleep -Milliseconds 5000 }
        $task = Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath '\' -ErrorAction Stop
        $taskInfo = Get-ScheduledTaskInfo -TaskName 'KTKQwenUserUpdater' -TaskPath '\' -ErrorAction Stop
        $report.task_state = [string]$task.State
        $report.task_last_result = [long]$taskInfo.LastTaskResult
        $report.task_last_run_utc = $taskInfo.LastRunTime.ToUniversalTime().ToString('o')
    } catch { $report.task_state = 'unknown' }
    $temporary = $reportPath + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    [IO.File]::WriteAllText($temporary, ($report | ConvertTo-Json -Depth 8 -Compress))
    if (Test-Path -LiteralPath $reportPath -PathType Leaf) {
        if (([IO.File]::GetAttributes($reportPath) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_report_untrusted' }
        $reportBackup = $reportPath + '.' + [guid]::NewGuid().ToString('N') + '.bak'
        [IO.File]::Replace($temporary, $reportPath, $reportBackup)
        if (Test-Path -LiteralPath $reportBackup -PathType Leaf) { Remove-Item -LiteralPath $reportBackup -Force -ErrorAction Stop }
    } else { [IO.File]::Move($temporary, $reportPath) }
} catch { Write-Output 'KTK_USER_RUNNER_REPORT_UNAVAILABLE' }

# The SYSTEM update child can inspect the trusted original-user task even if
# the resident updater service has not restarted. Record only bounded fixed
# fields in the existing KTK public read-only-for-Users directory. This is
# diagnostic only: no additional task start, credentials, file or log contents.
try {
    $taskDiagRoot = Join-Path $env:ProgramData 'KTK\Updater\public'
    if (-not (Test-Path -LiteralPath $taskDiagRoot -PathType Container) -or
        ([IO.File]::GetAttributes($taskDiagRoot) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'ktk_task_diag_root_unavailable' }
    $taskDiag = [ordered]@{schema=1;version=$Version;at=[DateTime]::UtcNow.ToString('o');task_check='unavailable';task_events='none'}
    try {
        $task = Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath '\' -ErrorAction Stop
        $taskDiag.task_state = [string]$task.State
        $taskDiag.task_check = 'observed'
        $actions = @($task.Actions)
        $node = [string]$actions[0].Execute
        if ($actions.Count -ne 1 -or $task.Principal.LogonType -ne 'Interactive' -or
            $task.Principal.RunLevel -ne 'Limited' -or
            $node -cnotmatch '(?i)^[CD]:\\.+\\AppData\\Local\\KTK\\UserUpdater\\bin\\node\.exe$') { throw 'ktk_task_action_untrusted' }
        $taskRoot = Split-Path (Split-Path $node -Parent) -Parent
        $entry = Join-Path $taskRoot 'Run-KTKUserUpdate.mjs'
        if ([string]$actions[0].Arguments -cne ('"' + $entry + '"')) { throw 'ktk_task_action_untrusted' }
        $taskDiag.task_binary_present = Test-Path -LiteralPath $node -PathType Leaf
        $taskDiag.task_entry_present = Test-Path -LiteralPath $entry -PathType Leaf
        # Inspect only the fixed KTK LocalAI status file of this validated
        # interactive task owner. Never read user logs, model files or paths
        # supplied by a remote caller. A snapshot is not a live progress feed.
        $taskDiag.local_ai = @{state='missing'}
        try {
            $localAiRoot = Join-Path (Split-Path $taskRoot -Parent) 'LocalAI'
            if (Test-Path -LiteralPath $localAiRoot) {
                if (-not (Test-Path -LiteralPath $localAiRoot -PathType Container) -or
                    ([IO.File]::GetAttributes($localAiRoot) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'ktk_local_ai_status_directory_untrusted' }
                $statusFile = Join-Path $localAiRoot 'status.json'
                if (Test-Path -LiteralPath $statusFile) {
                    $statusItem = Get-Item -LiteralPath $statusFile -Force -ErrorAction Stop
                    if (-not $statusItem.PSIsContainer -and $statusItem.Length -gt 0 -and $statusItem.Length -le 4096 -and
                        ($statusItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                        $userStatus = Get-Content -LiteralPath $statusFile -Raw -ErrorAction Stop | ConvertFrom-Json
                        if ($userStatus.schema -ne 1 -or $userStatus.source -cne 'KTK_user_local_ai_job' -or
                            $userStatus.status -notin @('running','completed','failed') -or
                            [string]$userStatus.at -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$') { throw 'ktk_local_ai_status_untrusted' }
                        $taskDiag.local_ai = @{state='observed';status=[string]$userStatus.status;at=[string]$userStatus.at}
                        $phaseField = $userStatus.PSObject.Properties['phase']
                        $codeField = $userStatus.PSObject.Properties['code']
                        $doneField = $userStatus.PSObject.Properties['bytes_done']
                        $totalField = $userStatus.PSObject.Properties['bytes_total']
                        if ($phaseField -and [string]$phaseField.Value -cmatch '^[a-z0-9_]{1,70}$') { $taskDiag.local_ai.phase=[string]$phaseField.Value }
                        if ($codeField -and [string]$codeField.Value -cmatch '^[a-z][a-z0-9_]{2,80}$') { $taskDiag.local_ai.code=[string]$codeField.Value }
                        if ($doneField -and $totalField -and [string]$doneField.Value -cmatch '^\d{1,12}$' -and
                            [string]$totalField.Value -cmatch '^\d{1,12}$' -and
                            [long]$totalField.Value -le 100000000000 -and [long]$doneField.Value -le [long]$totalField.Value) {
                            $taskDiag.local_ai.bytes_done=[long]$doneField.Value
                            $taskDiag.local_ai.bytes_total=[long]$totalField.Value
                        }
                    } else { throw 'ktk_local_ai_status_untrusted' }
                }
            }
        } catch { $taskDiag.local_ai = @{state='unavailable'} }
        try {
            $taskInfo = Get-ScheduledTaskInfo -TaskName 'KTKQwenUserUpdater' -TaskPath '\' -ErrorAction Stop
            $taskDiag.task_last_result = [long]$taskInfo.LastTaskResult
            $taskDiag.task_last_run_utc = $taskInfo.LastRunTime.ToUniversalTime().ToString('o')
        } catch { $taskDiag.task_last_info = 'unavailable' }
    } catch { $taskDiag.task_check = 'unavailable' }
    try {
        $eventFilter = @{LogName='Microsoft-Windows-TaskScheduler/Operational';Id=@(100,101,102,103,200,201,203);StartTime=(Get-Date).AddHours(-6)}
        foreach ($taskEvent in @(Get-WinEvent -FilterHashtable $eventFilter -MaxEvents 100 -ErrorAction Stop)) {
            $eventData = @{}
            foreach ($field in @(([xml]$taskEvent.ToXml()).Event.EventData.Data)) {
                if ($field.Name -in @('TaskName','ResultCode','ErrorCode')) { $eventData[[string]$field.Name] = [string]$field.'#text' }
            }
            if ($eventData.TaskName -cne '\KTKQwenUserUpdater') { continue }
            $taskDiag.task_events = 'found'
            $taskDiag.task_event_id = [int]$taskEvent.Id
            $taskDiag.task_event_utc = $taskEvent.TimeCreated.ToUniversalTime().ToString('o')
            $rawResult = [string]$(if ($eventData.ContainsKey('ResultCode')) { $eventData.ResultCode } else { $eventData.ErrorCode })
            if ($rawResult -cmatch '^0x[0-9A-Fa-f]{1,8}$') { $taskDiag.task_event_result = [Convert]::ToInt64($rawResult.Substring(2),16) }
            elseif ($rawResult -cmatch '^\d{1,10}$' -and [long]$rawResult -le 4294967295) { $taskDiag.task_event_result = [long]$rawResult }
            break
        }
    } catch { $taskDiag.task_events = 'unavailable' }
    $taskDiagFile = Join-Path $taskDiagRoot 'user-task-diagnostic.json'
    $taskDiagTemp = $taskDiagFile + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    $taskDiagJson = $taskDiag | ConvertTo-Json -Compress
    if ($taskDiagJson.Length -gt 2048) { throw 'ktk_task_diag_too_large' }
    [IO.File]::WriteAllText($taskDiagTemp, $taskDiagJson)
    if (Test-Path -LiteralPath $taskDiagFile) {
        if (-not (Test-Path -LiteralPath $taskDiagFile -PathType Leaf) -or
            ([IO.File]::GetAttributes($taskDiagFile) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'ktk_task_diag_untrusted' }
        $taskDiagBackup = $taskDiagFile + '.' + [guid]::NewGuid().ToString('N') + '.bak'
        [IO.File]::Replace($taskDiagTemp, $taskDiagFile, $taskDiagBackup)
        if (Test-Path -LiteralPath $taskDiagBackup -PathType Leaf) { Remove-Item -LiteralPath $taskDiagBackup -Force -ErrorAction Stop }
    } else { [IO.File]::Move($taskDiagTemp, $taskDiagFile) }
} catch { Write-Output 'KTK_USER_TASK_DIAGNOSTIC_UNAVAILABLE' }

if ($rotateUpdater) {
    # Register only a fixed, one-time SYSTEM task. It runs separately after
    # this update child exits; stopping the parent updater here would kill its
    # own update. The original user model task is not touched.
    try {
        & (Join-Path $release 'Upgrade-KTKUpdaterOnce.ps1') -Version $Version -Schedule
        $upgradeRegistration.status = 'scheduled'
    } catch {
        $upgradeRegistration.status = 'failed'
        $reason = [string]$_.Exception.Message
        if ($reason -cmatch '^updater_oneshot_[a-z_]{3,55}$') { $upgradeRegistration.code = $reason }
        else { $upgradeRegistration.code = 'updater_oneshot_schedule_failed' }
        Write-Output 'KTK_UPDATER_UPGRADE_ONESHOT_DEFERRED'
    } finally { Write-KTKUpgradeRegistration $upgradeRegistration }
}

if ($doLocalAI) {
# Verified user payload is retained for a logged-out opted-in user's next session.
$job = @{schema=1;version=$Version;attempt=[guid]::NewGuid().ToString('N');manifest_sha256=(Get-FileHash -LiteralPath (Join-Path $release 'MANIFEST.json') -Algorithm SHA256).Hash.ToLowerInvariant()} | ConvertTo-Json -Compress
$next = Join-Path $public ('job-' + [guid]::NewGuid().ToString('N') + '.tmp')
$backup = Join-Path $public ('job-prev-' + [guid]::NewGuid().ToString('N') + '.bak')
[IO.File]::WriteAllText($next, $job)
$active = Join-Path $public 'job.json'
if ((Test-Path -LiteralPath $active) -and
    ((-not (Test-Path -LiteralPath $active -PathType Leaf)) -or
     ([IO.File]::GetAttributes($active) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'unified_update_job_untrusted' }
# Windows PowerShell 5.1/.NET Framework requires a non-empty backup path.
if (Test-Path -LiteralPath $active) { [IO.File]::Replace($next, $active, $backup) }
else { [IO.File]::Move($next, $active) }
# Do not keep legacy explicit write grants inherited from a replaced job.
& icacls.exe $active '/reset' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'unified_update_job_acl_reset_failed' }
& icacls.exe $active '/inheritance:r' '/grant:r' '*S-1-5-18:F' '*S-1-5-32-544:F' '*S-1-5-32-545:R' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'unified_update_job_acl_failed' }
$jobAcl = Get-Acl -LiteralPath $active
if (-not $jobAcl.AreAccessRulesProtected) { throw 'unified_update_job_acl_untrusted' }
foreach ($ace in $jobAcl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($ace.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
        $ace.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544','S-1-5-32-545')) { throw 'unified_update_job_acl_untrusted' }
}
[IO.File]::WriteAllText($active, $job)
if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction Stop }
& schtasks.exe /run /tn $taskName | Out-Null
# A non-logged-in user means task is deferred to its next logon trigger.
# Failure here never undoes the already healthy MCP or destroys model bytes.
Write-Output 'KTK_USER_UPDATE_QUEUED'
} else {
    Write-Output 'KTK_MCP_UPDATE_ONLY'
}
} catch {
    # The already-installed updater (e.g. 0.18.12) knows only the safe
    # KTK_UPDATE_FAILURE marker. Preserve meaningful symbolic exceptions,
    # but encode non-symbolic PowerShell errors inside this trusted payload
    # before the old wrapper collapses them to "powershell_exception".
    $reason = [string]$_.Exception.Message
    if ($reason -cmatch '^[a-z][a-z0-9_]{2,63}$') { throw }
    $scriptName = [IO.Path]::GetFileName([string]$_.InvocationInfo.ScriptName)
    $scriptKey = switch -CaseSensitive ($scriptName) {
        'Maintain-KTKMCP.ps1' { 'maintain' }
        'Apply-KTKUnifiedRelease.ps1' { 'unified' }
        'Verify-KTKPackage.ps1' { 'verify' }
        default { 'other' }
    }
    $line = [int]$_.InvocationInfo.ScriptLineNumber
    if ($line -lt 1 -or $line -gt 9999) { $line = 0 }
    $type = [string]$_.Exception.GetType().Name
    if ($type -cnotmatch '^[A-Za-z]{3,40}$') { $type = 'exception' }
    throw ('ps_{0}_{1}_{2}' -f $scriptKey, $line, $type.ToLowerInvariant())
}
