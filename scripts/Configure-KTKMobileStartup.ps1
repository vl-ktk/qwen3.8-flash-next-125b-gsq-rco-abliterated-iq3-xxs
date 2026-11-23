# Separate original-user opt-in. Default: read-only. Never loads a model.
[CmdletBinding()]
param([switch]$Register,[switch]$Start,[switch]$Remove,[switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Remove -and ($Register -or $Start)) { throw 'mobile_startup_action_conflict' }
if ($CheckOnly -and ($Register -or $Start -or $Remove)) { throw 'mobile_startup_action_conflict' }
$root = Join-Path $env:ProgramFiles 'KTK\QwenMCP'
if ((Split-Path -Parent $MyInvocation.MyCommand.Path) -cne $root) { throw 'mobile_startup_installed_package_required' }
foreach ($dir in @((Join-Path $env:ProgramFiles 'KTK'),$root,(Join-Path $root 'bin'),(Join-Path $root 'runtime'),(Join-Path $root 'runtime\mobile-panel'))) {
    $item = Get-Item -LiteralPath $dir -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'mobile_startup_directory_untrusted' }
}
& (Join-Path $root 'Verify-KTKPackage.ps1') | Out-Null
& (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$node = Join-Path $root 'bin\node.exe'
$entry = Join-Path $root 'runtime\mobile-panel\launcher.mjs'
$arguments = '"' + $entry + '"'
$name = 'KTKQwenMobilePanel'
$existing = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing) {
    $taskSid = [string]$existing.Principal.UserId
    if ($taskSid -notmatch '^S-1-') { $taskSid = ([Security.Principal.NTAccount]::new($taskSid)).Translate([Security.Principal.SecurityIdentifier]).Value }
    if ($taskSid -cne $sid -or $existing.Principal.LogonType -ne 'Interactive' -or $existing.Principal.RunLevel -ne 'Limited' -or
        @($existing.Actions).Count -ne 1 -or [string]$existing.Actions[0].Execute -cne $node -or
        [string]$existing.Actions[0].Arguments -cne $arguments -or [string]$existing.Actions[0].WorkingDirectory -cne $root -or
        @($existing.Triggers).Count -ne 1 -or [string]$existing.Triggers[0].UserId -cne $sid -or
        [string]$existing.Settings.ExecutionTimeLimit -cne 'PT0S') { throw 'mobile_startup_existing_task_untrusted' }
}
if ($Remove) {
    if ($existing) { Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false }
    Write-Output 'KTK_MOBILE_STARTUP_REMOVED_LISTENER_NOT_STOPPED'; return
}
if (-not $Register -and -not $Start) { Write-Output 'KTK_MOBILE_STARTUP_PLAN_ONLY'; return }
if (-not $existing) {
    if (-not $Register) { throw 'mobile_startup_task_absent' }
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $folder = $scheduler.GetFolder('\')
    $definition = $scheduler.NewTask(0)
    $definition.RegistrationInfo.Description = 'KTK original-user mobile listener; no automatic model load.'
    $definition.Principal.UserId = $sid
    $definition.Principal.LogonType = 3
    $definition.Principal.RunLevel = 0
    $definition.Settings.Enabled = $true
    $definition.Settings.AllowDemandStart = $true
    $definition.Settings.StartWhenAvailable = $true
    $definition.Settings.ExecutionTimeLimit = 'PT0S'
    $definition.Settings.MultipleInstances = 2
    $definition.Settings.DisallowStartIfOnBatteries = $false
    $definition.Settings.StopIfGoingOnBatteries = $false
    $definition.Settings.RestartInterval = 'PT1M'
    $definition.Settings.RestartCount = 999
    $trigger = $definition.Triggers.Create(9)
    $trigger.UserId = $sid
    $action = $definition.Actions.Create(0)
    $action.Path = $node; $action.Arguments = $arguments; $action.WorkingDirectory = $root
    # TASK_CREATE only: never replace a raced-in or foreign task.
    $null = $folder.RegisterTaskDefinition($name,$definition,2,$sid,$null,3,$null)
}
if ($Start) { Start-ScheduledTask -TaskName $name -TaskPath '\' }
Write-Output 'KTK_MOBILE_STARTUP_CONFIGURED_NO_MODEL_LOAD'
