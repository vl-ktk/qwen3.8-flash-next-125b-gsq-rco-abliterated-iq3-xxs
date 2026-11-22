# Ephemeral Windows CI only: register and inspect a fake, never-executed action.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -cne 'true') { throw 'ci_only' }
$root = Join-Path $env:LOCALAPPDATA 'KTK\UserUpdater'
$expected = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'KTK\UserUpdater'))
if ([IO.Path]::GetFullPath($root) -cne $expected -or (Test-Path -LiteralPath $root)) { throw 'fixture_root_not_new' }
$name = 'KTKQwenCUDAAcceptance'
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'fixture_task_exists' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$created = $false
try {
    New-Item -ItemType Directory -Path (Join-Path $root 'bin') -Force | Out-Null
    $created = $true
    New-Item -ItemType Directory -Path (Join-Path $root 'runtime') | Out-Null
    [IO.File]::WriteAllText((Join-Path $root 'bin\node.exe'),'NONEXECUTABLE FIXTURE, NEVER RUN')
    [IO.File]::WriteAllText((Join-Path $root 'Run-KTKCUDAAcceptance.mjs'),'throw Error("CI MUST NEVER EXECUTE THIS");')
    [IO.File]::WriteAllText((Join-Path $root 'owner.json'),(@{schema=1;sid=$sid}|ConvertTo-Json -Compress))
    & (Join-Path $PSScriptRoot '..\..\scripts\Register-KTKCUDAAcceptance.ps1') -UserRoot $root -OwnerSid $sid
    $task = Get-ScheduledTask -TaskName $name -TaskPath '\'
    if (@($task.Triggers | Where-Object { $null -ne $_ }).Count -ne 0 -or $task.Principal.LogonType -ne 'Interactive' -or
        $task.Principal.RunLevel -ne 'Limited' -or $task.Settings.StartWhenAvailable -or $task.State -ne 'Ready') { throw 'task_contract_failed' }
    $info = Get-ScheduledTaskInfo -TaskName $name -TaskPath '\'
    if ($info.LastRunTime.Year -gt 2000) { throw 'task_was_started' }
    & (Join-Path $PSScriptRoot '..\..\scripts\Register-KTKCUDAAcceptance.ps1') -UserRoot $root -OwnerSid $sid
    Write-Output 'PASS: demand-only limited-user task registered idempotently; action never executed.'
} finally {
    if ($created) {
        $task = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
        if ($task -and @($task.Actions).Count -eq 1 -and [string]$task.Actions[0].Execute -ceq (Join-Path $root 'bin\node.exe')) {
            Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
        }
        if ([IO.Path]::GetFullPath($root) -cne $expected -or -not $root.StartsWith($env:LOCALAPPDATA,[StringComparison]::OrdinalIgnoreCase)) { throw 'cleanup_path_invalid' }
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
