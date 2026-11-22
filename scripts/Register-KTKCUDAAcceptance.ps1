# Fixed demand-only task. No triggers, model start, passwords or user-selected executable.
param([Parameter(Mandatory=$true)][string]$UserRoot,
      [Parameter(Mandatory=$true)][string]$OwnerSid,
      [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($UserRoot -cnotmatch '(?i)^[CD]:\\.+\\AppData\\Local\\KTK\\UserUpdater$' -or
    $OwnerSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$') { throw 'acceptance_owner_invalid' }
if ($CheckOnly) { Write-Output 'KTK CUDA acceptance task contract checked; no task created.'; return }
$current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($current -cne 'S-1-5-18' -and $current -cne $OwnerSid) { throw 'acceptance_registration_owner_denied' }
$node = Join-Path $UserRoot 'bin\node.exe'
$entry = Join-Path $UserRoot 'Run-KTKCUDAAcceptance.mjs'
$arguments = '"' + $entry + '"'
foreach ($dir in @((Split-Path (Split-Path $UserRoot -Parent) -Parent),(Split-Path $UserRoot -Parent),$UserRoot,(Join-Path $UserRoot 'bin'),(Join-Path $UserRoot 'runtime'))) {
    $item = Get-Item -LiteralPath $dir -Force -ErrorAction Stop
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'acceptance_directory_untrusted' }
}
foreach ($file in @($node,$entry,(Join-Path $UserRoot 'owner.json'))) {
    $item = Get-Item -LiteralPath $file -Force -ErrorAction Stop
    if ($item.PSIsContainer -or $item.Length -lt 1 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'acceptance_file_untrusted' }
}
$owner = Get-Content -LiteralPath (Join-Path $UserRoot 'owner.json') -Raw | ConvertFrom-Json
if ($owner.schema -ne 1 -or [string]$owner.sid -cne $OwnerSid) { throw 'acceptance_owner_mismatch' }
$name = 'KTKQwenCUDAAcceptance'
$existing = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing) {
    $sid = [string]$existing.Principal.UserId
    if ($sid -notmatch '^S-1-') { $sid = ([Security.Principal.NTAccount]::new($sid)).Translate([Security.Principal.SecurityIdentifier]).Value }
    if ($sid -cne $OwnerSid -or $existing.Principal.LogonType -ne 'Interactive' -or $existing.Principal.RunLevel -ne 'Limited' -or
        @($existing.Triggers | Where-Object { $null -ne $_ }).Count -ne 0 -or @($existing.Actions).Count -ne 1 -or
        [string]$existing.Actions[0].Execute -cne $node -or [string]$existing.Actions[0].Arguments -cne $arguments -or
        $existing.State -ne 'Ready') { throw 'acceptance_existing_task_untrusted_or_busy' }
    Write-Output 'KTK_CUDA_ACCEPTANCE_TASK_READY'
    return
}
$scheduler = New-Object -ComObject Schedule.Service
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
$definition = $scheduler.NewTask(0)
$definition.RegistrationInfo.Description = 'KTK explicitly approved CUDA and manual-chat acceptance; demand only, no startup trigger.'
$definition.Principal.UserId = $OwnerSid
$definition.Principal.LogonType = 3
$definition.Principal.RunLevel = 0
$definition.Settings.Enabled = $true
$definition.Settings.AllowDemandStart = $true
$definition.Settings.StartWhenAvailable = $false
$definition.Settings.ExecutionTimeLimit = 'PT2H'
$definition.Settings.MultipleInstances = 2
$definition.Settings.DisallowStartIfOnBatteries = $false
$definition.Settings.StopIfGoingOnBatteries = $false
$action = $definition.Actions.Create(0)
$action.Path = $node
$action.Arguments = $arguments
$action.WorkingDirectory = $UserRoot
# TASK_CREATE only: never overwrite a task raced into existence.
$null = $folder.RegisterTaskDefinition($name,$definition,2,$OwnerSid,$null,3,$null)
Write-Output 'KTK_CUDA_ACCEPTANCE_TASK_READY'
