$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot '..\..\scripts\Move-KTKMobileListener.ps1')

$name = 'KTKMobileHandoffFixture-' + [guid]::NewGuid().ToString('N')
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$root = Join-Path ([IO.Path]::GetTempPath()) $name
$old = Join-Path $root 'release-0.18.72'
$next = Join-Path $root 'release-0.18.74'
$scheduler = New-Object -ComObject Schedule.Service
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
$handoff = $null
$busy = $null
$created = $false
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
    Write-Output 'KTK_MOBILE_LISTENER_HANDOFF_FIXTURE_OK'
} finally {
    if ($busy) { $busy.Stop() }
    if ($handoff -and $handoff.Lease) { $handoff.Lease.Dispose() }
    if ($created) { $folder.GetTask($name).Stop(0); $folder.DeleteTask($name,0) }
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
