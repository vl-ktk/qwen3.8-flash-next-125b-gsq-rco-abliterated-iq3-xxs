# Refresh only the already-owned KTK user task's fixed scripts from the
# verified Windows update payload. Never runs as a different user, edits task
# credentials, or invents a new model-download approval.
param([Parameter(Mandatory=$true)][string]$PackagePath,
      [Parameter(Mandatory=$true)][string]$Version,
      [switch]$CheckOnly,
      [switch]$UpdateMcpAfterMobileHandoff)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Version -cnotmatch '^0\.18\.[1-9][0-9]{0,3}$') { throw 'user_runner_version_invalid' }
if ($UpdateMcpAfterMobileHandoff -and ($Version -cne '0.18.79' -or $CheckOnly)) { throw 'user_runner_handoff_version_invalid' }
$syncOnly = $Version -in @('0.18.43','0.18.44','0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')
$files = @('Run-KTKUserUpdate.mjs','Run-KTKLocalAIJob.mjs','runtime\local-ai-setup.mjs')
$newFiles = @()
if ($syncOnly) {
    $files += @('runtime\strata-installer.mjs','runtime\sc117-model.mjs','runtime\sc117-inference.mjs')
}
if ($Version -in @('0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')) {
    $newFiles = @('Run-KTKCUDAAcceptance.mjs','Start-KTKLocalChat.mjs','Start-KTKLocalChat.cmd',
        'runtime\sc117-lifecycle.mjs','runtime\local-chat.mjs','runtime\local-chat-ui.mjs','runtime\sc117-acceptance.mjs',
        'runtime\local-ai-acceptance-remote.mjs')
    $files += $newFiles
}
# .69 repair of the exact observed inherited BUILTIN\Users rule.
# No change to ProgramData, no recursion, no child permission mutation.
function Get-KTKMobileChildAclSnapshot {
    $ktk = Join-Path $env:ProgramData 'KTK'
    $children = @(Get-ChildItem -LiteralPath $ktk -Force -ErrorAction Stop)
    if ($children.Count -gt 64) { throw 'user_runner_mobile_acl_children_unverified' }
    $snapshot = [ordered]@{}
    foreach ($child in $children) {
        if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_mobile_acl_child_untrusted' }
        $childAcl = Get-Acl -LiteralPath $child.FullName -ErrorAction Stop
        # A protected child does not inherit the changed parent DACL.
        if (-not $childAcl.AreAccessRulesProtected) { throw 'user_runner_mobile_acl_child_inherits' }
        $snapshot[$child.Name] = $childAcl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
    }
    return $snapshot
}
function Assert-KTKMobileChildAclSnapshot($Expected) {
    $actual = Get-KTKMobileChildAclSnapshot
    if ($actual.Count -ne $Expected.Count) { throw 'user_runner_mobile_acl_children_changed' }
    foreach ($name in $Expected.Keys) {
        if (-not $actual.Contains($name) -or $actual[$name] -cne $Expected[$name]) { throw 'user_runner_mobile_acl_children_changed' }
    }
}
function Get-KTKMobileParentAclRepair($Acl) {
    $trusted = @('S-1-5-18','S-1-5-32-544')
    $writeMask = 0xD0156
    if ($Acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne 'S-1-5-32-544' -or
        $Acl.AreAccessRulesProtected -or -not $Acl.AreAccessRulesCanonical) { throw 'user_runner_mobile_acl_repair_precondition' }
    $raw = [Security.AccessControl.RawSecurityDescriptor]::new($Acl.GetSecurityDescriptorBinaryForm(),0)
    if ($null -eq $raw.DiscretionaryAcl) { throw 'user_runner_mobile_acl_repair_precondition' }
    $count = 0
    for ($i=0; $i -lt $raw.DiscretionaryAcl.Count; $i++) {
        $ace = $raw.DiscretionaryAcl[$i]
        # Preserve other simple allow ACEs verbatim except conversion to
        # explicit rules; refuse complex or deny ACLs rather than reorder.
        if ($ace -isnot [Security.AccessControl.CommonAce] -or $ace.IsCallback -or
            $ace.AceQualifier -ne [Security.AccessControl.AceQualifier]::AccessAllowed) { throw 'user_runner_mobile_acl_repair_complex' }
        $sid = $ace.SecurityIdentifier.Value
        $mask = $ace.AccessMask -band $writeMask
        if ($sid -cnotin $trusted -and $mask -ne 0) {
            if ($sid -cne 'S-1-5-32-545' -or $mask -ne 278 -or
                [int]$ace.AceFlags -ne 18) { throw 'user_runner_mobile_acl_repair_precondition' }
            $count++
            # Only the four write bits actually observed on ALEX.
            $ace.AccessMask = $ace.AccessMask -band (-bnot 278)
        }
        $ace.AceFlags = [Security.AccessControl.AceFlags]([int]$ace.AceFlags -band (-bnot 16))
        if ($ace.AccessMask -eq 0) {
            $raw.DiscretionaryAcl.RemoveAce($i)
            $i--
        }
    }
    if ($count -ne 1) { throw 'user_runner_mobile_acl_repair_precondition' }
    $raw.SetFlags($raw.ControlFlags -bor [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected)
    $bytes = New-Object byte[] $raw.BinaryLength
    $raw.GetBinaryForm($bytes,0)
    $Acl.SetSecurityDescriptorBinaryForm($bytes,[Security.AccessControl.AccessControlSections]::Access)
    if (-not $Acl.AreAccessRulesProtected -or -not $Acl.AreAccessRulesCanonical) { throw 'user_runner_mobile_acl_repair_noncanonical' }
    foreach ($ace in $Acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $writeMask) -ne 0) -and
            $ace.IdentityReference.Value -cnotin $trusted) { throw 'user_runner_mobile_acl_repair_precondition' }
    }
}
function Assert-KTKMobileParentBackupFile([string]$Path) {
    $file = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($file.PSIsContainer -or $file.Length -gt 16384 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_mobile_acl_backup_untrusted' }
    $security = Get-Acl -LiteralPath $Path -ErrorAction Stop
    if (-not $security.AreAccessRulesProtected -or $security.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin @('S-1-5-18','S-1-5-32-544')) { throw 'user_runner_mobile_acl_backup_untrusted' }
    foreach ($entry in $security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($entry.AccessControlType -eq 'Allow' -and $entry.IdentityReference.Value -cnotin @('S-1-5-18','S-1-5-32-544')) { throw 'user_runner_mobile_acl_backup_untrusted' }
    }
}
function Save-KTKMobileParentAclBackup([string]$Before,[string]$After) {
    $updater = Join-Path $env:ProgramData 'KTK\Updater'
    $item = Get-Item -LiteralPath $updater -Force -ErrorAction Stop
    $acl = Get-Acl -LiteralPath $updater -ErrorAction Stop
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
        -not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin @('S-1-5-18','S-1-5-32-544')) { throw 'user_runner_mobile_acl_backup_untrusted' }
    foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band 0xD0156) -ne 0) -and
            $ace.IdentityReference.Value -cnotin @('S-1-5-18','S-1-5-32-544')) { throw 'user_runner_mobile_acl_backup_untrusted' }
        # Backup contains ACL identifiers; keep it only in the SYSTEM/admin store.
        if ($ace.AccessControlType -eq 'Allow' -and $ace.IdentityReference.Value -cnotin @('S-1-5-18','S-1-5-32-544')) { throw 'user_runner_mobile_acl_backup_untrusted' }
    }
    $backup = Join-Path $updater 'mobile-parent-acl-069.backup.json'
    $body = [ordered]@{schema=1;before=$Before;after=$After} | ConvertTo-Json -Compress
    if ([Text.Encoding]::UTF8.GetByteCount($body) -gt 16384) { throw 'user_runner_mobile_acl_backup_untrusted' }
    if (Test-Path -LiteralPath $backup) {
        Assert-KTKMobileParentBackupFile $backup
        if ([IO.File]::ReadAllText($backup) -cne $body) { throw 'user_runner_mobile_acl_backup_exists' }
        return
    }
    # Set the private DACL atomically at file creation; never rely on the
    # default security descriptor of a file inside a non-inheriting folder.
    $fileSecurity = [Security.AccessControl.FileSecurity]::new()
    $fileSecurity.SetAccessRuleProtection($true,$false)
    foreach ($id in @('S-1-5-18','S-1-5-32-544')) {
        $principal = [Security.Principal.SecurityIdentifier]::new($id)
        $fileSecurity.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))
    }
    $fileSecurity.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    $stream = [IO.FileStream]::new($backup,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$fileSecurity)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($body)
        $stream.Write($bytes,0,$bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
    Assert-KTKMobileParentBackupFile $backup
    if ([IO.File]::ReadAllText($backup) -cne $body) { throw 'user_runner_mobile_acl_backup_unverified' }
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
        $before = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
        $childSnapshot = $null
        $repair = $false
        if ($Version -ceq '0.18.69' -and $directory -ceq $ktk) {
            $conflict = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object {
                $_.AccessControlType -eq 'Allow' -and (([long]$_.FileSystemRights -band $writeMask) -ne 0) -and $_.IdentityReference.Value -cnotin $trusted
            })
            if ($conflict.Count -gt 0) {
                $childSnapshot = Get-KTKMobileChildAclSnapshot
                Get-KTKMobileParentAclRepair $acl
                $repair = $true
            }
        }
        $covered = [long]0
        foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
            if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $writeMask) -ne 0) -and
                $ace.IdentityReference.Value -cnotin $trusted) { throw 'user_runner_mobile_acl_existing_write_untrusted' }
            if ($ace.IdentityReference.Value -ceq $OwnerSid -and $ace.AccessControlType -eq 'Allow' -and
                ($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0) {
                $covered = $covered -bor [long]$ace.FileSystemRights
            }
        }
        if (-not $repair -and ($covered -band [long]$rights) -eq [long]$rights) { continue }
        if (($covered -band [long]$rights) -ne [long]$rights) { $acl.AddAccessRule($rule) }
        $after = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
        $pending += @{path=$directory;before=$before;after=$after;acl=$acl;repair=$repair;children=$childSnapshot}
    }
    $applied = @()
    try {
        foreach ($item in $pending) {
            $current = Get-Acl -LiteralPath $item.path -ErrorAction Stop
            if ($current.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $item.before) { throw 'user_runner_mobile_acl_concurrent_change' }
            if ($item.repair) {
                Assert-KTKMobileChildAclSnapshot $item.children
                Save-KTKMobileParentAclBackup $item.before $item.after
                $current = Get-Acl -LiteralPath $item.path -ErrorAction Stop
                if ($current.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $item.before) { throw 'user_runner_mobile_acl_concurrent_change' }
                Assert-KTKMobileChildAclSnapshot $item.children
            }
            Set-Acl -LiteralPath $item.path -AclObject $item.acl -ErrorAction Stop
            $applied += $item
            $observed = Get-Acl -LiteralPath $item.path -ErrorAction Stop
            if ($observed.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $item.after) { throw 'user_runner_mobile_acl_verify_failed' }
            if ($item.repair) { Assert-KTKMobileChildAclSnapshot $item.children }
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
        if ($item.repair) { Assert-KTKMobileChildAclSnapshot $item.children }
        $acl.SetSecurityDescriptorSddlForm($item.before,[Security.AccessControl.AccessControlSections]::Access)
        Set-Acl -LiteralPath $item.path -AclObject $acl -ErrorAction Stop
        $restored = Get-Acl -LiteralPath $item.path -ErrorAction Stop
        if ($restored.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $item.before) { throw 'user_runner_mobile_acl_rollback_required' }
        if ($item.repair) { Assert-KTKMobileChildAclSnapshot $item.children }
    }
}

$mobileRelease = $Version -in @('0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')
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
if ($Version -in @('0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')) {
    # A running local panel may own the model. Do not modify its user runtime.
    $tcp = [Net.Sockets.TcpClient]::new()
    $panelListening = $false
    try { $tcp.Connect('127.0.0.1',18766); $panelListening = $true }
    catch { }
    finally { $tcp.Dispose() }
    if ($panelListening) { throw 'user_runner_panel_running' }
}

$mobileHandoff = $null
if ($mobileRelease) {
    # A running setup task may be using the old user-scoped files.
    $mobileTasks = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -ceq 'KTKQwenMobileSetup' })
    if ($mobileTasks.Count -gt 1 -or ($mobileTasks.Count -eq 1 -and $mobileTasks[0].State -ne 'Ready')) { throw 'user_runner_mobile_task_busy' }
    if ($Version -ceq '0.18.79') {
        . (Join-Path $PackagePath 'Move-KTKMobileListener.ps1')
        $mobileHandoff = Get-KTKMobileHandoff $sid $ktkRoot
    } else {
        $tcp = [Net.Sockets.TcpClient]::new()
        $mobileListening = $false
        try { $tcp.Connect('127.0.0.1',18767); $mobileListening = $true }
        catch {}
        finally { $tcp.Dispose() }
        if ($mobileListening) { throw 'user_runner_mobile_panel_running' }
    }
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
    if ($mobileHandoff) {
        $failureStage = 'mobile_listener_stop'
        Suspend-KTKMobileListener $mobileHandoff
    }
    $failureStage = 'replace_files'
    foreach ($item in $staged) {
        if ($item.created) { [IO.File]::Move($item.temp,$item.target) }
        else { [IO.File]::Replace($item.temp, $item.target, $item.backup) }
        $changes += $item
        if ((Get-FileHash -LiteralPath $item.target -Algorithm SHA256).Hash -cne $item.sha256) { throw 'user_runner_written_checksum' }
    }
    if ($Version -in @('0.18.45','0.18.47','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')) {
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
    if ($mobileHandoff) {
        $failureStage = 'mobile_listener_registration'
        Complete-KTKMobileHandoff $mobileHandoff
    }
    if ($UpdateMcpAfterMobileHandoff) {
        $failureStage = 'mobile_mcp_update'
        & (Join-Path $PackagePath 'Maintain-KTKMCP.ps1') -Action Update -PackagePath $PackagePath -Resume -UpdaterApproved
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
    if ($mobileHandoff -and $mobileHandoff.Lease) { $mobileHandoff.Lease.Dispose() }
    foreach ($item in $staged) {
        if (Test-Path -LiteralPath $item.temp -PathType Leaf) { Remove-Item -LiteralPath $item.temp -Force }
        if ($syncSucceeded -and (Test-Path -LiteralPath $item.backup -PathType Leaf)) { Remove-Item -LiteralPath $item.backup -Force }
    }
    if (-not $syncSucceeded -and $mobileHandoff -and $mobileHandoff.Touched) {
        try { Restore-KTKMobileHandoff $mobileHandoff }
        catch { throw 'user_runner_mobile_listener_rollback_required' }
    }
}
Write-Output 'KTK_USER_RUNNER_SYNCED'
if ($syncOnly) { return }
# Reuse only the existing, unexpired owner-approved attempt; never create one.
& (Join-Path $env:SystemRoot 'System32\schtasks.exe') /run /tn 'KTKQwenUserUpdater' | Out-Null
if ($LASTEXITCODE -eq 0) { Write-Output 'KTK_LOCAL_AI_APPROVED_JOB_REQUEUED' }
else { Write-Output 'KTK_LOCAL_AI_AWAITS_USER_LOGIN' }
