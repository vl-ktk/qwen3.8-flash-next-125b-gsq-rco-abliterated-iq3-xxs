param([switch]$SystemTest,[switch]$OriginalUserTest,[string]$FixtureName,[string]$FixtureRoot,[string]$FixtureSid)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot '..\..\scripts\Move-KTKMobileListener.ps1')

$name = 'KTKMobileHandoffFixture-' + [guid]::NewGuid().ToString('N')
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$root = Join-Path ([IO.Path]::GetTempPath()) $name
$old = Join-Path $root 'release-0.18.72'
$next = Join-Path $root 'release-0.18.78'
$scheduler = New-Object -ComObject Schedule.Service
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
if ($OriginalUserTest) {
    if ($sid -cne $FixtureSid -or $FixtureName -cnotmatch '^KTKMobileHandoffFixture-[a-f0-9]{32}$' -or
        (Split-Path $FixtureRoot -Leaf) -cne $FixtureName) { throw 'fixture_original_identity_invalid' }
    $result = Join-Path $FixtureRoot 'original-result.txt'
    try {
        $task = $folder.GetTask($FixtureName)
        Start-KTKVerifiedMobileTask $task $FixtureSid (Join-Path $FixtureRoot 'release-0.18.78')
        Set-Content -LiteralPath $result -Value 'KTK_MOBILE_ORIGINAL_START_OK'
    } catch {
        Set-Content -LiteralPath $result -Value ([string]$_.Exception.Message)
        throw
    }
    return
}
if ($SystemTest) {
    if ($sid -cne 'S-1-5-18' -or $FixtureName -cnotmatch '^KTKMobileHandoffFixture-[a-f0-9]{32}$' -or
        $FixtureSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or (Split-Path $FixtureRoot -Leaf) -cne $FixtureName) {
        throw 'fixture_system_identity_invalid'
    }
    $result = Join-Path $FixtureRoot 'system-result.txt'
    $handoff = $null
    try {
        $before = $folder.GetTask($FixtureName)
        $source = Join-Path $FixtureRoot 'release-0.18.72'
        $target = Join-Path $FixtureRoot 'release-0.18.78'
        Assert-KTKMobileTaskDefinition $before.Definition $FixtureSid $source
        $handoff = @{Name=$FixtureName;Folder=$folder;Old=$source;Next=$target;Sid=$FixtureSid;Root=$FixtureRoot;
            Xml=$before.Xml;Sddl=$before.GetSecurityDescriptor(7);WasRunning=$true;Touched=$false;Lease=$null}
        Suspend-KTKMobileListener $handoff
        Complete-KTKMobileHandoff $handoff
        $updated = $folder.GetTask($FixtureName)
        if ($updated.GetSecurityDescriptor(7) -cne $handoff.Sddl -or $updated.GetInstances(0).Count -ne 0) { throw 'fixture_system_task_changed' }
        $handoff.Lease.Dispose()
        $handoff.Lease = $null
        Restore-KTKMobileHandoff $handoff
        Assert-KTKMobileTaskDefinition $folder.GetTask($FixtureName).Definition $FixtureSid $source
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        do {
            if (@(Get-KTKMobileListeners 18767).Count -eq 1) { break }
            Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $deadline)
        $handoff.Xml = $folder.GetTask($FixtureName).Xml
        Suspend-KTKMobileListener $handoff
        Complete-KTKMobileHandoff $handoff
        Set-Content -LiteralPath $result -Value 'KTK_MOBILE_SYSTEM_HANDOFF_OK'
    } catch {
        Set-Content -LiteralPath $result -Value ([string]$_.Exception.Message)
        throw
    } finally {
        if ($handoff -and $handoff.Lease) { $handoff.Lease.Dispose() }
    }
    return
}
$handoff = $null
$busy = $null
$created = $false
$systemCreated = $false
$originalCreated = $false
$systemName = $name + '-System'
$originalName = $name + '-Original'
try {
    foreach ($release in @($old,$next)) {
        $runtime = Join-Path $release 'runtime\mobile-panel'
        $bin = Join-Path $release 'bin'
        $null = New-Item -ItemType Directory -Path $runtime,$bin -Force
        Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination (Join-Path $bin 'node.exe')
        Set-Content -LiteralPath (Join-Path $runtime 'launcher.mjs') -Value 'throw new Error("fixture should never start");'
    }
    $definition = $scheduler.NewTask(0)
    $definition.Principal.UserId = $sid
    $definition.Principal.LogonType = 3
    $definition.Principal.RunLevel = 0
    $definition.Settings.AllowDemandStart = $true
    $definition.Settings.MultipleInstances = 2
    $definition.Settings.ExecutionTimeLimit = 'PT0S'
    $trigger = $definition.Triggers.Create(9)
    $trigger.UserId = $sid
    $action = $definition.Actions.Create(0)
    $action.Path = Join-Path $old 'bin\node.exe'
    $action.Arguments = '"' + (Join-Path $old 'runtime\mobile-panel\launcher.mjs') + '"'
    $action.WorkingDirectory = $old
    $task = $folder.RegisterTaskDefinition($name,$definition,34,$sid,$null,3,$null)
    $created = $true
    $before = $task.LastRunTime
    Assert-KTKMobileTaskDefinition $task.Definition $sid $old
    $handoff = @{Name=$name;Folder=$folder;Task=$task;Old=$old;Next=$next;Sid=$sid;Root=$root;
        Xml=$task.Xml;Sddl=$task.GetSecurityDescriptor(7);WasRunning=$false;Touched=$false;Lease=$null}

    $busy = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,18764)
    $busy.Start()
    try {
        Suspend-KTKMobileListener $handoff
        throw 'fixture_expected_bound_port_refusal'
    } catch {
        if ([string]$_.Exception.Message -cne 'user_runner_mobile_inference_active' -or $handoff.Touched) { throw }
    } finally {
        $busy.Stop()
        $handoff.Lease.Dispose()
        $handoff.Lease = $null
    }

    Suspend-KTKMobileListener $handoff
    Complete-KTKMobileHandoff $handoff
    $current = $folder.GetTask($name)
    Assert-KTKMobileTaskDefinition $current.Definition $sid $next
    if ($current.LastRunTime -ne $before -or $current.GetInstances(0).Count -ne 0) { throw 'fixture_listener_started' }
    if ($current.GetSecurityDescriptor(7) -cne $handoff.Sddl) { throw 'fixture_task_acl_changed' }

    $handoff.Lease.Dispose()
    $handoff.Lease = $null
    Restore-KTKMobileHandoff $handoff
    $current = $folder.GetTask($name)
    Assert-KTKMobileTaskDefinition $current.Definition $sid $old
    if ($current.LastRunTime -ne $before -or $current.GetInstances(0).Count -ne 0) { throw 'fixture_rollback_started_listener' }

    Set-Content -LiteralPath (Join-Path $old 'runtime\mobile-panel\launcher.mjs') -Value "import {createServer} from 'node:net'; createServer().listen(18767, '127.0.0.1');"
    $null = $current.Run($null)
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $listeners = @(Get-KTKMobileListeners 18767)
        if ($listeners.Count -eq 1) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($listeners.Count -ne 1) { throw 'fixture_listener_did_not_start' }
    Assert-KTKMobileListenerProcess $listeners[0] $sid $old
    $handoff.Xml = $current.Xml
    $handoff.WasRunning = $true
    $handoff.Touched = $false
    Suspend-KTKMobileListener $handoff
    Complete-KTKMobileHandoff $handoff
    if (@(Get-KTKMobileListeners 18767).Count -ne 0 -or $folder.GetTask($name).GetInstances(0).Count -ne 0) {
        throw 'fixture_replacement_started_listener'
    }
    $handoff.Lease.Dispose()
    $handoff.Lease = $null
    Restore-KTKMobileHandoff $handoff
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        if (@(Get-KTKMobileListeners 18767).Count -eq 1) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)

    Set-Content -LiteralPath (Join-Path $next 'runtime\mobile-panel\launcher.mjs') -Value "import {createServer} from 'node:net'; createServer().listen(18767, '127.0.0.1');"
    $system = $scheduler.NewTask(0)
    $system.Principal.UserId = 'S-1-5-18'
    $system.Principal.LogonType = 5
    $system.Settings.AllowDemandStart = $true
    $system.Settings.ExecutionTimeLimit = 'PT2M'
    $action = $system.Actions.Create(0)
    $action.Path = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $action.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -SystemTest -FixtureName "' + $name + '" -FixtureRoot "' + $root + '" -FixtureSid "' + $sid + '"'
    $systemTask = $folder.RegisterTaskDefinition($systemName,$system,34,'S-1-5-18',$null,5,$null)
    $systemCreated = $true
    $null = $systemTask.Run($null)
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    $receipt = Join-Path $root 'system-result.txt'
    do {
        if ($systemTask.GetInstances(0).Count -eq 0 -and (Test-Path -LiteralPath $receipt -PathType Leaf)) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not (Test-Path -LiteralPath $receipt -PathType Leaf)) { throw 'fixture_system_handoff_not_reported' }
    $result = (Get-Content -LiteralPath $receipt -Raw).Trim()
    if ($result -cne 'KTK_MOBILE_SYSTEM_HANDOFF_OK') { throw $result }

    $original = $scheduler.NewTask(0)
    $original.Principal.UserId = $sid
    $original.Principal.LogonType = 3
    $original.Principal.RunLevel = 0
    $original.Settings.AllowDemandStart = $true
    $original.Settings.ExecutionTimeLimit = 'PT1M'
    $action = $original.Actions.Create(0)
    $action.Path = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $action.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -OriginalUserTest -FixtureName "' + $name + '" -FixtureRoot "' + $root + '" -FixtureSid "' + $sid + '"'
    $originalTask = $folder.RegisterTaskDefinition($originalName,$original,34,$sid,$null,3,$null)
    $originalCreated = $true
    $null = $originalTask.Run($null)
    $receipt = Join-Path $root 'original-result.txt'
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    do {
        $listeners = @(Get-KTKMobileListeners 18767)
        if ($listeners.Count -eq 1 -and (Test-Path -LiteralPath $receipt -PathType Leaf)) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not (Test-Path -LiteralPath $receipt -PathType Leaf)) { throw 'fixture_original_start_not_reported' }
    $result = (Get-Content -LiteralPath $receipt -Raw).Trim()
    if ($result -cne 'KTK_MOBILE_ORIGINAL_START_OK') { throw $result }
    if ($listeners.Count -ne 1) { throw 'fixture_rebound_listener_did_not_start' }
    Assert-KTKMobileListenerProcess $listeners[0] $sid $next
    Write-Output 'KTK_MOBILE_LISTENER_HANDOFF_FIXTURE_OK'
} finally {
    if ($busy) { $busy.Stop() }
    if ($handoff -and $handoff.Lease) { $handoff.Lease.Dispose() }
    if ($originalCreated) { $folder.GetTask($originalName).Stop(0); $folder.DeleteTask($originalName,0) }
    if ($systemCreated) { $folder.GetTask($systemName).Stop(0); $folder.DeleteTask($systemName,0) }
    if ($created) { $folder.GetTask($name).Stop(0); $folder.DeleteTask($name,0) }
    # The test restores a running listener before cleanup. Task Scheduler
    # can report Stop before Windows releases the fixture's executable.
    $cleanupDeadline = [DateTime]::UtcNow.AddSeconds(10)
    while (Test-Path -LiteralPath $root) {
        try { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop }
        catch {
            if ([DateTime]::UtcNow -ge $cleanupDeadline) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}
