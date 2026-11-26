# Isolated native Windows ACL fixture; never modifies a real KTK directory.
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -cne 'true') { throw 'ci_only' }
$root=Join-Path $env:RUNNER_TEMP ('ktk-acl-test-'+[guid]::NewGuid().ToString('N'))
$old=$env:ProgramData
try {
    $null=New-Item -ItemType Directory -Path (Join-Path $root 'KTK\Updater\public') -Force
    $env:ProgramData=$root
    $target=Join-Path $root 'KTK'
    $acl=Get-Acl -LiteralPath $target
    $users=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
    $ace=[Security.AccessControl.FileSystemAccessRule]::new($users,[Security.AccessControl.FileSystemRights]::CreateDirectories,
        [Security.AccessControl.InheritanceFlags]::ContainerInherit,[Security.AccessControl.PropagationFlags]::InheritOnly,
        [Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($ace)
    Set-Acl -LiteralPath $target -AclObject $acl
    $before=(Get-Acl -LiteralPath $target).Sddl
    $errors=$null;$tokens=$null
    $ast=[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '..\..\scripts\Apply-KTKUnifiedRelease.ps1')).Path,[ref]$tokens,[ref]$errors)
    if ($errors.Count -ne 0) { throw 'parse_failed' }
    $fn=@($ast.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Get-KTKMobileAclDiagnostic'},$true))
    if ($fn.Count -ne 1) { throw 'missing_diagnostic' }
    . ([scriptblock]::Create($fn[0].Extent.Text))
    $rows=@(Get-KTKMobileAclDiagnostic)
    if ($rows.Count -ne 3 -or $rows[0].role -cne 'ktk' -or $rows[0].status -cne 'observed') { throw 'wrong_directory_roles' }
    $match=@($rows[0].conflicts | Where-Object { $_.principal -ceq 'users' -and ($_.write_mask -band 4) -ne 0 -and ($_.propagation -band 2) -ne 0 })
    if ($match.Count -lt 1) { throw 'missing_inherit_only_creation_ace' }
    if ((Get-Acl -LiteralPath $target).Sddl -cne $before) { throw 'diagnostic_modified_acl' }
    $json=$rows | ConvertTo-Json -Depth 8 -Compress
    if ($json -match 'S-1-5-|[A-Za-z]:\\|PRIVATE') { throw 'unbounded_acl_output' }
    Write-Output 'PASS: native ACL conflict classification and read-only behavior.'
} finally {
    $env:ProgramData=$old
    if (Test-Path -LiteralPath $root -PathType Container) { Remove-Item -LiteralPath $root -Recurse -Force }
}
