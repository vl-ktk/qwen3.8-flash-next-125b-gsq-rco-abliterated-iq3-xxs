# Isolated fixture: exercise actual repair planner, apply and rollback.
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -cne 'true') { throw 'ci_only' }
$root=Join-Path $env:RUNNER_TEMP ('ktk-acl-repair-'+[guid]::NewGuid().ToString('N'))
$old=$env:ProgramData
$section=[Security.AccessControl.AccessControlSections]::Access
try {
    $null=New-Item -ItemType Directory -Path $root
    # Parent supplies exactly the ALEX observed Users allow ACE.
    $acl=Get-Acl -LiteralPath $root
    $acl.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;CI;0x0012019f;;;BU)',$section)
    Set-Acl -LiteralPath $root -AclObject $acl
    $target=Join-Path $root 'KTK'
    $child=Join-Path $target 'Updater'
    $null=New-Item -ItemType Directory -Path $child -Force
    $acl=Get-Acl -LiteralPath $target
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    Set-Acl -LiteralPath $target -AclObject $acl
    $acl=Get-Acl -LiteralPath $child
    $acl.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)',$section)
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    Set-Acl -LiteralPath $child -AclObject $acl
    $env:ProgramData=$root
    $tokens=$null;$errors=$null
    $ast=[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\..\scripts\Sync-KTKUserRunner.ps1')).Path,[ref]$tokens,[ref]$errors)
    if ($errors.Count -ne 0) { throw 'parse_failed' }
    foreach ($name in @('Get-KTKMobileChildAclSnapshot','Assert-KTKMobileChildAclSnapshot','Get-KTKMobileParentAclRepair','Restore-KTKMobileAncestorMetadata','Assert-KTKMobileParentBackupFile','Save-KTKMobileParentAclBackup')) {
        $fn=@($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$true))
        if ($fn.Count -ne 1) { throw 'fixture_function_missing' }
        . ([scriptblock]::Create($fn[0].Extent.Text))
    }
    $beforeAcl=Get-Acl -LiteralPath $target
    $before=$beforeAcl.GetSecurityDescriptorSddlForm($section)
    $children=Get-KTKMobileChildAclSnapshot
    Get-KTKMobileParentAclRepair $beforeAcl
    $after=$beforeAcl.GetSecurityDescriptorSddlForm($section)
    if ((Get-Acl -LiteralPath $target).GetSecurityDescriptorSddlForm($section) -cne $before) { throw 'planner_mutated_live_acl' }
    if ($after -ceq $before -or -not $beforeAcl.AreAccessRulesProtected) { throw 'repair_not_planned' }
    $beforeRules=[Security.AccessControl.RawSecurityDescriptor]::new($before)
    $afterRules=[Security.AccessControl.RawSecurityDescriptor]::new($after)
    $expected=@($beforeRules.DiscretionaryAcl | ForEach-Object {
        $mask=$_.AccessMask
        if ($_.SecurityIdentifier.Value -ceq 'S-1-5-32-545') { $mask=$mask -band (-bnot 278) }
        if ($mask -ne 0) { '{0}:{1}:{2}' -f $_.SecurityIdentifier.Value,$mask,([int]$_.AceFlags -band (-bnot 16)) }
    } | Sort-Object)
    $actual=@($afterRules.DiscretionaryAcl | ForEach-Object { '{0}:{1}:{2}' -f $_.SecurityIdentifier.Value,$_.AccessMask,[int]$_.AceFlags } | Sort-Object)
    if (($expected -join ';') -cne ($actual -join ';')) { throw 'unrelated_rights_changed' }
    Save-KTKMobileParentAclBackup $before $after
    Save-KTKMobileParentAclBackup $before $after
    $backup=Join-Path $child 'mobile-parent-acl-069.backup.json'
    Assert-KTKMobileParentBackupFile $backup
    $saved=[IO.File]::ReadAllText($backup) | ConvertFrom-Json
    if ($saved.before -cne $before -or $saved.after -cne $after) { throw 'backup_mismatch' }
    $refused=$false
    try { Save-KTKMobileParentAclBackup $before ($after+'mismatch') } catch { $refused=$true }
    if (-not $refused) { throw 'backup_overwritten' }
    Set-Acl -LiteralPath $target -AclObject $beforeAcl
    Assert-KTKMobileChildAclSnapshot $children
    $observed=(Get-Acl -LiteralPath $target).GetSecurityDescriptorSddlForm($section)
    if ($observed -cne $after) { throw 'repair_apply_mismatch' }
    Restore-KTKMobileAncestorMetadata @(@{path=$target;before=$before;after=$after;repair=$true;children=$children})
    if ((Get-Acl -LiteralPath $target).GetSecurityDescriptorSddlForm($section) -cne $before) { throw 'rollback_mismatch' }
    $unsafe=Join-Path $target 'unprotected-child'
    $null=New-Item -ItemType Directory -Path $unsafe
    $refused=$false
    try { $null=Get-KTKMobileChildAclSnapshot } catch { $refused=$true }
    if (-not $refused) { throw 'unprotected_child_accepted' }
    Write-Output 'PASS: exact Users write repair, other rules retained, protected children unchanged, rollback, unsafe child refusal.'
} finally {
    $env:ProgramData=$old
    if (Test-Path -LiteralPath $root -PathType Container) { Remove-Item -LiteralPath $root -Recurse -Force }
}
