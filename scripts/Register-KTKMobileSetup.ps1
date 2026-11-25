# Fixed demand-only original-user mobile setup task.
# Called by the verified installer/sync workflow, never with remote paths.
# Registration does not execute the runner, create keys, or load models.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$UserRoot,
      [Parameter(Mandatory=$true)][string]$OwnerSid,
      [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($UserRoot -cnotmatch '(?i)^[CD]:\\.+\\AppData\\Local\\KTK\\UserUpdater$' -or
    $OwnerSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or
    [IO.Path]::GetFullPath($UserRoot) -cne $UserRoot) { throw 'mobile_setup_owner_invalid' }
$current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($current -cne 'S-1-5-18' -and $current -cne $OwnerSid) { throw 'mobile_setup_registration_owner_denied' }
function Get-TaskSid($Task) {
    $sid = [string]$Task.Principal.UserId
    if ($sid -notmatch '^S-1-') { $sid = ([Security.Principal.NTAccount]::new($sid)).Translate([Security.Principal.SecurityIdentifier]).Value }
    return $sid
}
$node = Join-Path $UserRoot 'bin\node.exe'
$entry = Join-Path $UserRoot 'Run-KTKMobileSetup.mjs'
$arguments = '"' + $entry + '"'
$ownerFile = Join-Path $UserRoot 'owner.json'
$ktk = Split-Path $UserRoot -Parent
$local = Split-Path $ktk -Parent
foreach ($dir in @($local,$ktk,$UserRoot,(Join-Path $UserRoot 'bin'),(Join-Path $UserRoot 'runtime'))) {
    $item = Get-Item -LiteralPath $dir -Force -ErrorAction Stop
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'mobile_setup_directory_untrusted' }
}
foreach ($file in @($node,$entry,$ownerFile,(Join-Path $UserRoot 'Run-KTKUserUpdate.mjs'),
        (Join-Path $UserRoot 'Run-KTKCUDAAcceptance.mjs'),(Join-Path $UserRoot 'Run-KTKLocalAIJob.mjs'))) {
    $item = Get-Item -LiteralPath $file -Force -ErrorAction Stop
    if ($item.PSIsContainer -or $item.Length -lt 1 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'mobile_setup_file_untrusted' }
}
if ((Get-Item -LiteralPath $ownerFile).Length -gt 4096) { throw 'mobile_setup_owner_invalid' }
$owner = Get-Content -LiteralPath $ownerFile -Raw | ConvertFrom-Json
if ($owner.schema -ne 1 -or [string]$owner.sid -cne $OwnerSid) { throw 'mobile_setup_owner_mismatch' }

# Bind the new task to the already enrolled original-user updater. No
# alternate user account, action or working directory may be selected.
$updater = Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath '\' -ErrorAction Stop
if ((Get-TaskSid $updater) -cne $OwnerSid -or
    $updater.Principal.LogonType -ne 'Interactive' -or $updater.Principal.RunLevel -ne 'Limited' -or
    @($updater.Actions).Count -ne 1 -or
    [string]$updater.Actions[0].Execute -cne $node -or
    [string]$updater.Actions[0].Arguments -cne ('"' + (Join-Path $UserRoot 'Run-KTKUserUpdate.mjs') + '"') -or
    [string]$updater.Actions[0].WorkingDirectory -cne $UserRoot) { throw 'mobile_setup_updater_untrusted' }

$name = 'KTKQwenMobileSetup'
function Assert-MobileSetupTask($task) {
    if ((Get-TaskSid $task) -cne $OwnerSid -or
        $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or
        @($task.Triggers | Where-Object { $null -ne $_ }).Count -ne 0 -or @($task.Actions).Count -ne 1 -or
        [string]$task.Actions[0].Execute -cne $node -or
        [string]$task.Actions[0].Arguments -cne $arguments -or
        [string]$task.Actions[0].WorkingDirectory -cne $UserRoot -or
        -not $task.Settings.Enabled -or -not $task.Settings.AllowDemandStart -or $task.Settings.StartWhenAvailable -or
        [string]$task.Settings.ExecutionTimeLimit -cne 'PT5M' -or
        [string]$task.Settings.MultipleInstances -notin @('IgnoreNew','2') -or
        [int]$task.Settings.RestartCount -ne 0 -or
        $task.State -ne 'Ready') { throw 'mobile_setup_existing_task_untrusted_or_busy' }
}
# A successful root enumeration distinguishes absence from a failed CIM
# provider without depending on localized exception identifiers.
$matches = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -ceq $name })
if ($matches.Count -gt 1) { throw 'mobile_setup_task_lookup_failed' }
$existing = $null
if ($matches.Count -eq 1) { $existing = $matches[0] }
if ($existing) {
    Assert-MobileSetupTask $existing
    Write-Output 'KTK_MOBILE_SETUP_TASK_READY'
    return
}
if ($CheckOnly) { Write-Output 'KTK_MOBILE_SETUP_TASK_ABSENT'; return }
$scheduler = New-Object -ComObject Schedule.Service
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
$definition = $scheduler.NewTask(0)
$definition.RegistrationInfo.Description = 'KTK explicitly approved original-user mobile setup; demand only, never loads a model.'
$definition.Principal.UserId = $OwnerSid
$definition.Principal.LogonType = 3
$definition.Principal.RunLevel = 0
$definition.Settings.Enabled = $true
$definition.Settings.AllowDemandStart = $true
$definition.Settings.StartWhenAvailable = $false
$definition.Settings.ExecutionTimeLimit = 'PT5M'
$definition.Settings.MultipleInstances = 2
$definition.Settings.RestartCount = 0
$definition.Settings.DisallowStartIfOnBatteries = $false
$definition.Settings.StopIfGoingOnBatteries = $false
$action = $definition.Actions.Create(0)
$action.Path = $node
$action.Arguments = $arguments
$action.WorkingDirectory = $UserRoot
# TASK_CREATE (2), never replace a raced-in/foreign existing task.
$null = $folder.RegisterTaskDefinition($name,$definition,2,$OwnerSid,$null,3,$null)
Assert-MobileSetupTask (Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction Stop)
Write-Output 'KTK_MOBILE_SETUP_TASK_READY'
