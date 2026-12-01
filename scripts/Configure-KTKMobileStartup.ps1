# Separate original-user opt-in. Default: read-only. Never loads a model.
[CmdletBinding()]
param([switch]$Register,[switch]$Start,[switch]$Remove,[switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Remove -and ($Register -or $Start)) { throw 'mobile_startup_action_conflict' }
if ($CheckOnly -and ($Register -or $Start -or $Remove)) { throw 'mobile_startup_action_conflict' }
$installed = Join-Path $env:ProgramFiles 'KTK\QwenMCP'
$release = Join-Path $env:ProgramData 'KTK\Updater\public\release-0.18.72'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($root -cne $installed -and $root -cne $release) { throw 'mobile_startup_installed_package_required' }
$trusted=@('S-1-5-18','S-1-5-32-544')
$writeMask=[long]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership)
function Assert-MobilePackageItem([string]$p) {
    $i=Get-Item -LiteralPath $p -Force -ErrorAction Stop
    if (($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'untrusted_package_link' }
    $acl=Get-Acl -LiteralPath $p -ErrorAction Stop
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin $trusted) { throw 'untrusted_package_owner' }
    foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $writeMask) -ne 0) -and $ace.IdentityReference.Value -cnotin $trusted) { throw 'untrusted_package_acl' }
    }
}
function Assert-MobilePackageTree([string]$p) {
    Assert-MobilePackageItem $p
    foreach ($child in (Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop)) {
        Assert-MobilePackageItem $child.FullName
        if ($child.PSIsContainer) { Assert-MobilePackageTree $child.FullName }
    }
}
if ($root -ceq $release) {
    foreach ($p in @((Join-Path $env:ProgramData 'KTK'),(Join-Path $env:ProgramData 'KTK\Updater'),(Split-Path $release -Parent))) { Assert-MobilePackageItem $p }
    Assert-MobilePackageTree $root
    $manifest = Get-Content -LiteralPath (Join-Path $root 'MANIFEST.json') -Raw | ConvertFrom-Json
    if ($manifest.schema -ne 1 -or $manifest.package_version -cne '0.18.72' -or $manifest.target -cne 'windows-x64') { throw 'mobile_package_version_invalid' }
}
foreach ($dir in @((Split-Path $root -Parent),$root,(Join-Path $root 'bin'),(Join-Path $root 'runtime'),(Join-Path $root 'runtime\mobile-panel'))) {
    $item = Get-Item -LiteralPath $dir -Force -ErrorAction Stop
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'mobile_startup_directory_untrusted' }
}
& (Join-Path $root 'Verify-KTKPackage.ps1') | Out-Null
$keyState = & (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly
if (($Register -or $Start) -and $keyState -cne 'KTK_MOBILE_KEY_VERIFIED') { throw 'mobile_startup_key_unverified' }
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
