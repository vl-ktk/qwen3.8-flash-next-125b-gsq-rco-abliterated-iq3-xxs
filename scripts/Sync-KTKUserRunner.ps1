# Refresh only the already-owned KTK user task's fixed scripts from the
# verified Windows update payload. Never runs as a different user, edits task
# credentials, or invents a new model-download approval.
param([Parameter(Mandatory=$true)][string]$PackagePath,
      [Parameter(Mandatory=$true)][string]$Version,
      [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Version -cnotmatch '^0\.18\.[1-9][0-9]{0,3}$') { throw 'user_runner_version_invalid' }
$syncOnly = $Version -in @('0.18.43','0.18.44','0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68')
$files = @('Run-KTKUserUpdate.mjs','Run-KTKLocalAIJob.mjs','runtime\local-ai-setup.mjs')
$newFiles = @()
if ($syncOnly) {
    $files += @('runtime\strata-installer.mjs','runtime\sc117-model.mjs','runtime\sc117-inference.mjs')
}
if ($Version -in @('0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68')) {
    $newFiles = @('Run-KTKCUDAAcceptance.mjs','Start-KTKLocalChat.mjs','Start-KTKLocalChat.cmd',
        'runtime\sc117-lifecycle.mjs','runtime\local-chat.mjs','runtime\local-chat-ui.mjs','runtime\sc117-acceptance.mjs',
        'runtime\local-ai-acceptance-remote.mjs')
    $files += $newFiles
}
# Source-only .66 migration: grant only metadata access on the two fixed
# ancestors to the enrolled SID. This does not grant directory enumeration,
# file read-data, write, ACL modification, or inherited child access.
# Applying the release requires the owner's separate approval for this change.
function Grant-KTKMobileAncestorMetadata([string]$OwnerSid) {
    if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18' -or
        $OwnerSid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$') { throw 'user_runner_mobile_acl_identity_untrusted' }
    $principal = [Security.Principal.SecurityIdentifier]::new($OwnerSid)
    $trusted = @('S-1-5-18','S-1-5-32-544')
    $writeMask = [long]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
        [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership)
    $rights = [Security.AccessControl.FileSystemRights]::ReadPermissions -bor
        [Security.AccessControl.FileSystemRights]::ReadAttributes -bor [Security.AccessControl.FileSystemRights]::Traverse
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($principal,$rights,
        [Security.AccessControl.InheritanceFlags]::None,[Security.AccessControl.PropagationFlags]::None,
        [Security.AccessControl.AccessControlType]::Allow)
    $ktk = Join-Path $env:ProgramData 'KTK'
    $updater = Join-Path $ktk 'Updater'
    $pending = @()
    foreach ($directory in @($ktk,$updater)) {
        $item = Get-Item -LiteralPath $directory -Force -ErrorAction Stop
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_mobile_acl_path_untrusted' }
        $acl = Get-Acl -LiteralPath $directory -ErrorAction Stop
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin $trusted) { throw 'user_runner_mobile_acl_owner_untrusted' }
        $covered = [long]0
        foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
            if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $writeMask) -ne 0) -and
                $ace.IdentityReference.Value -cnotin $trusted) { throw 'user_runner_mobile_acl_existing_write_untrusted' }
            if ($ace.IdentityReference.Value -ceq $OwnerSid -and $ace.AccessControlType -eq 'Allow' -and
                ($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0) {
                $covered = $covered -bor [long]$ace.FileSystemRights
            }
        }
        if (($covered -band [long]$rights) -eq [long]$rights) { continue }
        $before = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
        $acl.AddAccessRule($rule)
        $after = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
        $pending += @{path=$directory;before=$before;after=$after;acl=$acl}
    }
    $applied = @()
    try {
        foreach ($item in $pending) {
            $current = Get-Acl -LiteralPath $item.path -ErrorAction Stop
            if ($current.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $item.before) { throw 'user_runner_mobile_acl_concurrent_change' }
            Set-Acl -LiteralPath $item.path -AclObject $item.acl -ErrorAction Stop
            $applied += $item
            $observed = Get-Acl -LiteralPath $item.path -ErrorAction Stop
            if ($observed.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $item.after) { throw 'user_runner_mobile_acl_verify_failed' }
        }
    } catch {
        Restore-KTKMobileAncestorMetadata $applied
        throw
    }
    return $applied
}
function Restore-KTKMobileAncestorMetadata($Changes) {
    # Restore only this migration's exact ACL changes, never a concurrent edit.
    for ($i = $Changes.Count - 1; $i -ge 0; $i--) {
        $item = $Changes[$i]
        $acl = Get-Acl -LiteralPath $item.path -ErrorAction Stop
        if ($acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $item.after) { throw 'user_runner_mobile_acl_rollback_required' }
        $acl.SetSecurityDescriptorSddlForm($item.before,[Security.AccessControl.AccessControlSections]::Access)
        Set-Acl -LiteralPath $item.path -AclObject $acl -ErrorAction Stop
    }
}

$mobileRelease = $Version -in @('0.18.66','0.18.67','0.18.68')
if ($mobileRelease) {
    # Both new dependencies are also required by the revised remote-update
    # imports used by the existing original-user runtime.
    $mobileFiles = @('Run-KTKMobileSetup.mjs','runtime\mobile-setup-remote.mjs','runtime\mobile-setup-native.mjs')
    $newFiles += $mobileFiles
    $files += $mobileFiles
    $registrar = Join-Path $PackagePath 'Register-KTKMobileSetup.ps1'
    if (-not (Test-Path -LiteralPath $registrar -PathType Leaf) -or
        ([IO.File]::GetAttributes($registrar) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_payload_incomplete' }
}
foreach ($relative in $files) {
    $source = Join-Path $PackagePath $relative
    if (-not (Test-Path -LiteralPath $source -PathType Leaf) -or
        ([IO.File]::GetAttributes($source) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_payload_incomplete' }
}
if ($CheckOnly) { Write-Output 'KTK user runner fixed payload verified (no changes).'; return }
if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18') { throw 'user_runner_requires_system' }
& (Join-Path $PackagePath 'Verify-KTKPackage.ps1') | Out-Null
if (-not $syncOnly) {
    $public = Join-Path $env:ProgramData 'KTK\Updater\public'
    $jobPath = Join-Path $public 'local-ai-job.json'
    if (-not (Test-Path -LiteralPath $jobPath -PathType Leaf)) { Write-Output 'KTK_USER_RUNNER_NO_APPROVED_JOB'; return }
    if (([IO.File]::GetAttributes($jobPath) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_job_untrusted' }
    $job = Get-Content -LiteralPath $jobPath -Raw | ConvertFrom-Json
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($job.schema -ne 1 -or $job.action -notin @('prepare','repair') -or
        [string]$job.attempt -cnotmatch '^[a-f0-9]{32}$' -or
        [long]$job.created_at -gt $now -or [long]$job.expires_at -le $now -or
        ([long]$job.expires_at - [long]$job.created_at) -gt 86400000) { throw 'user_runner_job_untrusted' }
}

$task = Get-ScheduledTask -TaskName 'KTKQwenUserUpdater' -TaskPath '\' -ErrorAction Stop
if (@($task.Actions).Count -ne 1 -or $task.Principal.LogonType -ne 'Interactive' -or
    $task.Principal.RunLevel -ne 'Limited' -or $task.State -notin @('Ready','Queued') -or
    ($syncOnly -and $task.State -ne 'Ready')) { throw 'user_runner_task_not_ready' }
$node = [string]$task.Actions[0].Execute
$entry = [string]$task.Actions[0].Arguments
if ($node -cnotmatch '(?i)^[CD]:\\.+\\AppData\\Local\\KTK\\UserUpdater\\bin\\node\.exe$') { throw 'user_runner_task_path_untrusted' }
$root = Split-Path (Split-Path $node -Parent) -Parent
if ($entry -cne ('"' + (Join-Path $root 'Run-KTKUserUpdate.mjs') + '"')) { throw 'user_runner_task_action_untrusted' }
$sid = [string]$task.Principal.UserId
if ($sid -notmatch '^S-1-') { $sid = ([Security.Principal.NTAccount]::new($sid)).Translate([Security.Principal.SecurityIdentifier]).Value }
if ($sid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { throw 'user_runner_owner_untrusted' }
$ktkRoot = Split-Path $root -Parent
$localRoot = Split-Path $ktkRoot -Parent
foreach ($directory in @($localRoot,$ktkRoot,$root,(Join-Path $root 'runtime'))) {
    if (-not (Test-Path -LiteralPath $directory -PathType Container) -or
        ([IO.File]::GetAttributes($directory) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_directory_untrusted' }
}
$ownerFile = Get-Item -LiteralPath (Join-Path $root 'owner.json') -Force -ErrorAction Stop
if ($ownerFile.PSIsContainer -or ($ownerFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
    $ownerFile.Length -lt 1 -or $ownerFile.Length -gt 4096) { throw 'user_runner_owner_untrusted' }
$owner = Get-Content -LiteralPath $ownerFile.FullName -Raw | ConvertFrom-Json
if ($owner.schema -ne 1 -or [string]$owner.sid -cne $sid) { throw 'user_runner_owner_untrusted' }
if ($Version -in @('0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68')) {
    # A running local panel may own the model. Do not modify its user runtime.
    $tcp = [Net.Sockets.TcpClient]::new()
    $panelListening = $false
    try { $tcp.Connect('127.0.0.1',18766); $panelListening = $true }
    catch { }
    finally { $tcp.Dispose() }
    if ($panelListening) { throw 'user_runner_panel_running' }
}

if ($mobileRelease) {
    # Do not replace runtime components under an active mobile listener or
    # a running/queued setup task. No process is stopped by this migration.
    $mobileTasks = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -ceq 'KTKQwenMobileSetup' })
    if ($mobileTasks.Count -gt 1 -or ($mobileTasks.Count -eq 1 -and $mobileTasks[0].State -ne 'Ready')) { throw 'user_runner_mobile_task_busy' }
    $tcp = [Net.Sockets.TcpClient]::new()
    $mobileListening = $false
    try { $tcp.Connect('127.0.0.1',18767); $mobileListening = $true }
    catch {}
    finally { $tcp.Dispose() }
    if ($mobileListening) { throw 'user_runner_mobile_panel_running' }
}

# Stage and verify every byte before replacing any existing file. A crash
# between replacements cannot start inference: both job entrypoints are
# no-inference versions, and a missing matching helper fails closed.
$changes = @()
$staged = @()
$syncSucceeded = $false
$mobileAclChanges = @()
$failureStage = 'stage_files'
try {
    foreach ($relative in $files) {
        $source = Join-Path $PackagePath $relative
        $target = Join-Path $root $relative
        $created = -not (Test-Path -LiteralPath $target)
        if ($created -and $relative -cnotin $newFiles) { throw 'user_runner_existing_file_untrusted' }
        if (-not $created -and (-not (Test-Path -LiteralPath $target -PathType Leaf) -or
            ([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw 'user_runner_existing_file_untrusted' }
        $digest = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
        if (-not $created -and (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ceq $digest) { continue }
        $tmp = $target + '.ktk-' + [guid]::NewGuid().ToString('N') + '.tmp'
        $backup = $target + '.ktk-' + [guid]::NewGuid().ToString('N') + '.bak'
        [IO.File]::Copy($source, $tmp, $false)
        if ((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -cne $digest) { throw 'user_runner_staging_checksum' }
        $staged += @{temp=$tmp;target=$target;backup=$backup;sha256=$digest;created=$created}
    }
    $failureStage = 'replace_files'
    foreach ($item in $staged) {
        if ($item.created) { [IO.File]::Move($item.temp,$item.target) }
        else { [IO.File]::Replace($item.temp, $item.target, $item.backup) }
        $changes += $item
        if ((Get-FileHash -LiteralPath $item.target -Algorithm SHA256).Hash -cne $item.sha256) { throw 'user_runner_written_checksum' }
    }
    if ($Version -in @('0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68')) {
        $failureStage = 'cuda_registration'
        & (Join-Path $PackagePath 'Register-KTKCUDAAcceptance.ps1') -UserRoot $root -OwnerSid $sid | Out-Null
    }
    if ($mobileRelease) {
        # The fixed verified registrar performs TASK_CREATE only, after
        # all files are staged and checked. It never starts this task.
        $failureStage = 'ancestor_metadata'
        $mobileAclChanges = @(Grant-KTKMobileAncestorMetadata $sid)
        $failureStage = 'mobile_registration'
        & (Join-Path $PackagePath 'Register-KTKMobileSetup.ps1') -UserRoot $root -OwnerSid $sid | Out-Null
    }
    $syncSucceeded = $true
} catch {
    # Preserve only fixed error codes, never raw paths, account names,
    # exception messages, or ACL contents from Windows.
    $caught = [string]$_.Exception.Message
    $failureCode = 'user_runner_' + $failureStage + '_failed'
    if ($caught -cmatch '^user_runner_[a-z_]{3,55}$') { $failureCode = $caught }
    elseif ($caught -cmatch '^mobile_setup_[a-z_]{3,42}$') { $failureCode = 'user_runner_' + $caught }
    elseif ($caught -cmatch '^acceptance_[a-z_]{3,42}$') { $failureCode = 'user_runner_' + $caught }
    if ($mobileAclChanges.Count -gt 0) { Restore-KTKMobileAncestorMetadata $mobileAclChanges }
    for ($index = $changes.Count - 1; $index -ge 0; $index--) {
        $item = $changes[$index]
        if ($item.created) {
            if ((Test-Path -LiteralPath $item.target -PathType Leaf) -and
                ([IO.File]::GetAttributes($item.target) -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and
                (Get-FileHash -LiteralPath $item.target -Algorithm SHA256).Hash -ceq $item.sha256) {
                Remove-Item -LiteralPath $item.target -Force
            } else { throw 'user_runner_rollback_required' }
            continue
        }
        if (-not (Test-Path -LiteralPath $item.backup -PathType Leaf) -or
            ([IO.File]::GetAttributes($item.backup) -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
            -not (Test-Path -LiteralPath $item.target -PathType Leaf) -or
            ([IO.File]::GetAttributes($item.target) -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
            (Get-FileHash -LiteralPath $item.target -Algorithm SHA256).Hash -cne $item.sha256) { throw 'user_runner_rollback_required' }
        try {
            $failedCopy = $item.backup + '.failed'
            [IO.File]::Replace($item.backup, $item.target, $failedCopy)
        } catch { throw 'user_runner_rollback_required' }
    }
    throw $failureCode
} finally {
    foreach ($item in $staged) {
        if (Test-Path -LiteralPath $item.temp -PathType Leaf) { Remove-Item -LiteralPath $item.temp -Force }
        if ($syncSucceeded -and (Test-Path -LiteralPath $item.backup -PathType Leaf)) { Remove-Item -LiteralPath $item.backup -Force }
    }
}
Write-Output 'KTK_USER_RUNNER_SYNCED'
if ($syncOnly) { return }
# Reuse only the existing, unexpired owner-approved attempt; never create one.
& (Join-Path $env:SystemRoot 'System32\schtasks.exe') /run /tn 'KTKQwenUserUpdater' | Out-Null
if ($LASTEXITCODE -eq 0) { Write-Output 'KTK_LOCAL_AI_APPROVED_JOB_REQUEUED' }
else { Write-Output 'KTK_LOCAL_AI_AWAITS_USER_LOGIN' }
