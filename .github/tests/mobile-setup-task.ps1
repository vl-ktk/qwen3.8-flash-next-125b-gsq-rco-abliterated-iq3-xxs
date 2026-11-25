# Ephemeral native Windows CI: register fake, never-executed task actions.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -cne 'true') { throw 'ci_only' }
$root = Join-Path $env:LOCALAPPDATA 'KTK\UserUpdater'
$expected = [IO.Path]::GetFullPath($root)
$updaterName = 'KTKQwenUserUpdater'
$name = 'KTKQwenMobileSetup'
if ($root -cne $expected -or (Test-Path -LiteralPath $root)) { throw 'fixture_root_not_new' }
foreach ($taskName in @($updaterName,$name)) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { throw 'fixture_task_exists' }
}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$node = Join-Path $root 'bin\node.exe'
$register = Join-Path $PSScriptRoot '..\..\scripts\Register-KTKMobileSetup.ps1'
$created = $false
$updaterCreated = $false
$mobileCreated = $false
function New-FixtureTask([string]$TaskName,[string]$Entry) {
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $folder = $scheduler.GetFolder('\')
    $definition = $scheduler.NewTask(0)
    $definition.Principal.UserId = $sid
    $definition.Principal.LogonType = 3
    $definition.Principal.RunLevel = 0
    $definition.Settings.Enabled = $true
    $definition.Settings.AllowDemandStart = $true
    $definition.Settings.StartWhenAvailable = $false
    $definition.Settings.ExecutionTimeLimit = 'PT5M'
    $definition.Settings.MultipleInstances = 2
    $action = $definition.Actions.Create(0)
    $action.Path = $node
    $action.Arguments = '"' + (Join-Path $root $Entry) + '"'
    $action.WorkingDirectory = $root
    $null = $folder.RegisterTaskDefinition($TaskName,$definition,2,$sid,$null,3,$null)
}
try {
    New-Item -ItemType Directory -Path (Join-Path $root 'bin') -Force | Out-Null
    $created = $true
    New-Item -ItemType Directory -Path (Join-Path $root 'runtime') | Out-Null
    [IO.File]::WriteAllText($node,'NONEXECUTABLE FIXTURE, NEVER RUN')
    foreach ($file in @('Run-KTKUserUpdate.mjs','Run-KTKMobileSetup.mjs','Run-KTKCUDAAcceptance.mjs','Run-KTKLocalAIJob.mjs')) {
        [IO.File]::WriteAllText((Join-Path $root $file),'throw Error("CI MUST NEVER EXECUTE THIS");')
    }
    [IO.File]::WriteAllText((Join-Path $root 'owner.json'),(@{schema=1;sid=$sid}|ConvertTo-Json -Compress))
    New-FixtureTask $updaterName 'Run-KTKUserUpdate.mjs'
    $updaterCreated = $true
    if ((& $register -UserRoot $root -OwnerSid $sid -CheckOnly) -cne 'KTK_MOBILE_SETUP_TASK_ABSENT') { throw 'check_only_contract_failed' }
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'check_only_created_task' }

    # Register a mismatched fixture, then ensure the real registrar refuses
    # rather than replacing it. Neither fixture action is ever executed.
    New-FixtureTask $name 'Run-KTKCUDAAcceptance.mjs'
    $mobileCreated = $true
    $rejected = $false
    try { & $register -UserRoot $root -OwnerSid $sid | Out-Null }
    catch { if ($_.Exception.Message -notmatch 'mobile_setup_existing_task_untrusted_or_busy') { throw }; $rejected = $true }
    if (-not $rejected) { throw 'mismatched_task_accepted' }
    $foreign = Get-ScheduledTask -TaskName $name -TaskPath '\'
    if ([string]$foreign.Actions[0].Arguments -cne ('"' + (Join-Path $root 'Run-KTKCUDAAcceptance.mjs') + '"')) { throw 'foreign_task_modified' }
    Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
    $mobileCreated = $false
    # From now on registration may create the fixture task. Cleanup verifies
    # the exact fixture executable before removing it even if validation fails.
    $mobileCreated = $true
    if ((& $register -UserRoot $root -OwnerSid $sid) -cne 'KTK_MOBILE_SETUP_TASK_READY') { throw 'registration_failed' }
    $task = Get-ScheduledTask -TaskName $name -TaskPath '\'
    if (@($task.Triggers | Where-Object { $null -ne $_ }).Count -ne 0 -or
        $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or
        $task.Settings.StartWhenAvailable -or $task.State -ne 'Ready' -or
        [string]$task.Settings.ExecutionTimeLimit -cne 'PT5M' -or
        [string]$task.Actions[0].Execute -cne $node -or
        [string]$task.Actions[0].Arguments -cne ('"' + (Join-Path $root 'Run-KTKMobileSetup.mjs') + '"')) { throw 'task_contract_failed' }
    if ((Get-ScheduledTaskInfo -TaskName $name -TaskPath '\').LastRunTime.Year -gt 2000) { throw 'task_was_started' }
    if ((& $register -UserRoot $root -OwnerSid $sid) -cne 'KTK_MOBILE_SETUP_TASK_READY') { throw 'idempotency_failed' }
    if ((& $register -UserRoot $root -OwnerSid $sid -CheckOnly) -cne 'KTK_MOBILE_SETUP_TASK_READY') { throw 'existing_check_failed' }
    if ((Get-ScheduledTaskInfo -TaskName $updaterName -TaskPath '\').LastRunTime.Year -gt 2000) { throw 'updater_was_started' }
    Write-Output 'PASS: separate original-user demand-only mobile task, check-only, no overwrite, no execution.'
} finally {
    if ($created) {
        foreach ($item in @(@{name=$name;created=$mobileCreated},@{name=$updaterName;created=$updaterCreated})) {
            if ($item.created) {
                $task = Get-ScheduledTask -TaskName $item.name -TaskPath '\' -ErrorAction SilentlyContinue
                if ($task -and @($task.Actions).Count -eq 1 -and [string]$task.Actions[0].Execute -ceq $node) {
                    Unregister-ScheduledTask -TaskName $item.name -TaskPath '\' -Confirm:$false
                }
            }
        }
        if ([IO.Path]::GetFullPath($root) -cne $expected -or -not $root.StartsWith($env:LOCALAPPDATA,[StringComparison]::OrdinalIgnoreCase) -or
            ([IO.File]::GetAttributes($root) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'cleanup_path_invalid' }
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
