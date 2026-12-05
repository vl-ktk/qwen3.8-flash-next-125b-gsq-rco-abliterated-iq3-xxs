# One-time KTK-only privileged updater code rotation. The updater cannot
# safely stop itself from its own update child; Task Scheduler starts this
# fixed, verified action independently after the normal update has finished.
# No user task, model files, OS reboot, secrets or arbitrary commands.
param([Parameter(Mandatory=$true)][string]$Version,
      [switch]$Schedule, [switch]$Run, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$modeCount = ([int][bool]$Schedule) + ([int][bool]$Run) + ([int][bool]$CheckOnly)
if ($modeCount -ne 1) { throw 'updater_oneshot_mode_invalid' }
if ($Version -cnotmatch '^0\.18\.[1-9][0-9]{0,3}$') { throw 'updater_oneshot_version_invalid' }
$public = Join-Path $env:ProgramData 'KTK\Updater\public'
$release = Join-Path $public ('release-' + $Version)
$taskName = $(if ($Version -ceq '0.18.79') { 'KTKQwenUpdaterUpgradeOnce079' } elseif ($Version -ceq '0.18.78') { 'KTKQwenUpdaterUpgradeOnce078' } elseif ($Version -ceq '0.18.77') { 'KTKQwenUpdaterUpgradeOnce077' } elseif ($Version -ceq '0.18.76') { 'KTKQwenUpdaterUpgradeOnce076' } elseif ($Version -ceq '0.18.75') { 'KTKQwenUpdaterUpgradeOnce075' } elseif ($Version -ceq '0.18.74') { 'KTKQwenUpdaterUpgradeOnce074' } elseif ($Version -ceq '0.18.73') { 'KTKQwenUpdaterUpgradeOnce073' } elseif ($Version -ceq '0.18.72') { 'KTKQwenUpdaterUpgradeOnce072' } elseif ($Version -ceq '0.18.71') { 'KTKQwenUpdaterUpgradeOnce071' } elseif ($Version -ceq '0.18.70') { 'KTKQwenUpdaterUpgradeOnce070' } elseif ($Version -ceq '0.18.69') { 'KTKQwenUpdaterUpgradeOnce069' } elseif ($Version -ceq '0.18.68') { 'KTKQwenUpdaterUpgradeOnce068' } elseif ($Version -ceq '0.18.67') { 'KTKQwenUpdaterUpgradeOnce067' } elseif ($Version -ceq '0.18.66') { 'KTKQwenUpdaterUpgradeOnce066' } elseif ($Version -ceq '0.18.65') { 'KTKQwenUpdaterUpgradeOnce065' } elseif ($Version -ceq '0.18.64') { 'KTKQwenUpdaterUpgradeOnce064' } elseif ($Version -ceq '0.18.63') { 'KTKQwenUpdaterUpgradeOnce063' } elseif ($Version -ceq '0.18.62') { 'KTKQwenUpdaterUpgradeOnce062' } elseif ($Version -ceq '0.18.61') { 'KTKQwenUpdaterUpgradeOnce061' } elseif ($Version -ceq '0.18.60') { 'KTKQwenUpdaterUpgradeOnce060' } elseif ($Version -ceq '0.18.59') { 'KTKQwenUpdaterUpgradeOnce059' } elseif ($Version -ceq '0.18.58') { 'KTKQwenUpdaterUpgradeOnce058' } elseif ($Version -ceq '0.18.57') { 'KTKQwenUpdaterUpgradeOnce057' } elseif ($Version -ceq '0.18.56') { 'KTKQwenUpdaterUpgradeOnce056' } elseif ($Version -ceq '0.18.55') { 'KTKQwenUpdaterUpgradeOnce055' } elseif ($Version -ceq '0.18.54') { 'KTKQwenUpdaterUpgradeOnce054' } elseif ($Version -ceq '0.18.53') { 'KTKQwenUpdaterUpgradeOnce053' } elseif ($Version -ceq '0.18.52') { 'KTKQwenUpdaterUpgradeOnce052' } elseif ($Version -ceq '0.18.51') { 'KTKQwenUpdaterUpgradeOnce051' } elseif ($Version -ceq '0.18.50') { 'KTKQwenUpdaterUpgradeOnce050' } elseif ($Version -ceq '0.18.49') { 'KTKQwenUpdaterUpgradeOnce049' } elseif ($Version -ceq '0.18.48') { 'KTKQwenUpdaterUpgradeOnce048' } elseif ($Version -ceq '0.18.47') { 'KTKQwenUpdaterUpgradeOnce047' } elseif ($Version -ceq '0.18.46') { 'KTKQwenUpdaterUpgradeOnce046' } elseif ($Version -ceq '0.18.45') { 'KTKQwenUpdaterUpgradeOnce045' } elseif ($Version -ceq '0.18.42') { 'KTKQwenUpdaterUpgradeOnce042' } elseif ($Version -ceq '0.18.40') { 'KTKQwenUpdaterUpgradeOnce040' } elseif ($Version -ceq '0.18.39') { 'KTKQwenUpdaterIntegrityOnce039' } elseif ($Version -ceq '0.18.38') { 'KTKQwenUpdaterUpgradeOnce038' } elseif ($Version -ceq '0.18.36') { 'KTKQwenUpdaterUpgradeOnce036' } elseif ($Version -ceq '0.18.35') { 'KTKQwenUpdaterUpgradeOnce035' } else { 'KTKQwenUpdaterUpgradeOnce' })
$script = Join-Path $release 'Upgrade-KTKUpdaterOnce.ps1'
$installer = Join-Path $release 'Install-KTKUpdater.ps1'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
function Assert-KTKOneShotPackage {
    foreach ($file in @($script,$installer,(Join-Path $release 'Verify-KTKPackage.ps1'),$powershell)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf) -or
            ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'updater_oneshot_release_missing' }
    }
    if (-not (Test-Path -LiteralPath $public -PathType Container) -or
        ([IO.File]::GetAttributes($public) -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
        ([IO.File]::GetAttributes($release) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'updater_oneshot_release_untrusted' }
}
if ($CheckOnly) { Assert-KTKOneShotPackage; Write-Output 'KTK updater one-shot package path present; no action'; return }
$taskArguments = ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $script + '" -Version ' + $Version + ' -Run')
if ($Schedule) {
    Assert-KTKOneShotPackage
    if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18') { throw 'updater_oneshot_requires_system' }
    & (Join-Path $release 'Verify-KTKPackage.ps1') | Out-Null
    if (Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue) { throw 'updater_oneshot_task_exists' }
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $taskArguments
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(45)
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 7) -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'One-time verified KTK updater service rotation only' -ErrorAction Stop | Out-Null
    # A direct scheduled start avoids dependence on a delayed time trigger;
    # the action itself waits until the prior updater reports final success.
    Start-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop
    Write-Output 'KTK_UPDATER_UPGRADE_ONESHOT_QUEUED'
    return
}

$outcome = 'failed'
$failure = 'updater_oneshot_unknown'
$integrityChecks = $null
try {
    Assert-KTKOneShotPackage
    if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18') { throw 'updater_oneshot_requires_system' }
    & (Join-Path $release 'Verify-KTKPackage.ps1') | Out-Null
    $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction Stop
    $singleAction = @($task.Actions).Count -eq 1
    $exactExecutable = $singleAction -and [string]$task.Actions[0].Execute -ieq $powershell
    $exactArguments = $singleAction -and [string]$task.Actions[0].Arguments -ceq $taskArguments
    $principalText = [string]$task.Principal.UserId
    $principalLiteral = $principalText -in @('SYSTEM','S-1-5-18')
    $principalSystemSid = $principalText -eq 'S-1-5-18'
    if (-not $principalSystemSid) {
        try {
            $account = New-Object System.Security.Principal.NTAccount -ArgumentList $principalText
            $principalSystemSid = $account.Translate([Security.Principal.SecurityIdentifier]).Value -ceq 'S-1-5-18'
        } catch { $principalSystemSid = $false }
    }
    # Public telemetry consists ONLY of fixed boolean comparisons. Never
    # persist the executable, arguments, principal name, SID, path or errors.
    $integrityChecks = @{ action_single=[bool]$singleAction; executable_exact=[bool]$exactExecutable
        arguments_exact=[bool]$exactArguments; principal_literal=[bool]$principalLiteral
        principal_resolves_system=[bool]$principalSystemSid }
    if ($Version -ceq '0.18.39') {
        # Diagnostic-only: prove the exact Windows representation and STOP.
        # No Install-KTKUpdater -Live or user/model job on this release.
        $outcome = 'diagnosed'
        $failure = $null
    } else {
    # Windows can return the same LocalSystem principal as a localized account
    # name instead of literal SYSTEM. The live 0.18.39 receipt proved that its
    # SID resolves to S-1-5-18. Apply that invariant to EVERY actual rotation;
    # new release numbers must never fall back to localized string matching.
    # Single-action, executable and exact arguments checks remain mandatory.
    $trustedPrincipal = $principalSystemSid
    if (-not ($singleAction -and $exactExecutable -and $exactArguments -and $trustedPrincipal)) { throw 'updater_oneshot_task_untrusted' }
    $statusPath = Join-Path $env:ProgramData 'KTK\Updater\status.json'
    $deadline = [DateTime]::UtcNow.AddMinutes(3)
    $ready = $false
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $item = Get-Item -LiteralPath $statusPath -ErrorAction Stop
            if ($item.Length -le 4096 -and $item.Length -gt 0 -and
                ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                $status = Get-Content -LiteralPath $statusPath -Raw -ErrorAction Stop | ConvertFrom-Json
                if ($status.status -ceq 'updated' -and $status.version -ceq $Version) { $ready = $true; break }
            }
        } catch { }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) { throw 'updater_oneshot_update_not_finished' }
    # Existing transactional installer stages the replacement, stops only
    # KTKQwenUpdater, verifies loopback health, and restores Updater.previous
    # if the new KTK service cannot start. This task is NOT its descendant.
    & $installer -Live | Out-Null
    if ((Get-Service -Name 'KTKQwenUpdater' -ErrorAction Stop).Status -ne 'Running') { throw 'updater_oneshot_service_not_running' }
    $outcome = 'upgraded'
    $failure = $null
    }
} catch {
    $candidate = [string]$_.Exception.Message
    if ($candidate -cmatch '^updater_oneshot_[a-z_]{3,55}$') { $failure = $candidate }
    else { $failure = 'updater_oneshot_install_failed' }
} finally {
    # Only bounded public telemetry; no exception messages, paths, accounts,
    # logs or environment. The public directory is SYSTEM-owned, Users RX.
    try {
        $receipt = Join-Path $public 'updater-upgrade.json'
        $next = $receipt + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
        $record = @{schema=1;version=$Version;at=[DateTime]::UtcNow.ToString('o');status=$outcome;code=$failure}
        if ($Version -ceq '0.18.39' -and $integrityChecks) { $record.integrity_checks = $integrityChecks }
        [IO.File]::WriteAllText($next, ($record | ConvertTo-Json -Compress))
        if (Test-Path -LiteralPath $receipt) {
            if (-not (Test-Path -LiteralPath $receipt -PathType Leaf) -or
                ([IO.File]::GetAttributes($receipt) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'updater_oneshot_receipt_untrusted' }
            $backup = $receipt + '.' + [guid]::NewGuid().ToString('N') + '.bak'
            [IO.File]::Replace($next,$receipt,$backup)
            if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction Stop }
        } else { [IO.File]::Move($next,$receipt) }
    } catch { Write-Output 'KTK_UPDATER_UPGRADE_RECEIPT_UNAVAILABLE' }
    try {
        $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
        if ($task -and @($task.Actions).Count -eq 1 -and
            [string]$task.Actions[0].Execute -ieq $powershell -and
            [string]$task.Actions[0].Arguments -ceq $taskArguments) {
            Unregister-ScheduledTask -TaskName $taskName -TaskPath '\' -Confirm:$false -ErrorAction Stop
        }
    } catch { Write-Output 'KTK_UPDATER_UPGRADE_TASK_CLEANUP_UNAVAILABLE' }
}
if ($Version -ceq '0.18.39' -and $outcome -eq 'diagnosed') { Write-Output 'KTK_UPDATER_INTEGRITY_DIAG_COMPLETE'; return }
if ($outcome -ne 'upgraded') { throw 'updater_oneshot_failed' }
Write-Output 'KTK_UPDATER_UPGRADE_ONESHOT_COMPLETE'
