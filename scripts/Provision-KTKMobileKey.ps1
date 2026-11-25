# Source-only Windows mobile key provisioner. Default: inspect; -Create: explicit.
# Execute only as the original non-elevated user, after owner consent.
# No Cloudflare mutations, no service installation, no GPU actions, no secret output.
[CmdletBinding(DefaultParameterSetName='Inspect')]
param(
    [Parameter(ParameterSetName='Create')][switch]$Create,
    [Parameter(Mandatory=$true,ParameterSetName='Import')][byte[]]$ImportKey,
    [Parameter(ParameterSetName='Inspect')][switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
function Deny([string]$code) { throw $code }
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $id.User
if (-not $sid -or $sid.Value -in @('S-1-5-18','S-1-5-19','S-1-5-20')) { Deny 'mobile_key_original_user_required' }
$who = & (Join-Path $env:SystemRoot 'System32\whoami.exe') /groups /fo csv /nh | Out-String
if ($LASTEXITCODE -ne 0 -or $who -notmatch 'S-1-5-4' -or $who -notmatch 'S-1-16-8192' -or
    $who -match 'S-1-16-(?:12[0-9]{3}|16[0-9]{3}|20[0-9]{3})') { Deny 'mobile_key_medium_interactive_required' }
$local = [string]$env:LOCALAPPDATA
if (-not [IO.Path]::IsPathRooted($local) -or
    $local -match '\\Windows\\(?:ServiceProfiles|System32\\config\\systemprofile)(?:\\|$)') {
    Deny 'mobile_key_untrusted_path'
}
$root = Join-Path $local 'KTK'
$dir = Join-Path $root 'LocalAI'
$target = Join-Path $dir 'mobile-origin.key'
foreach ($part in @($root,$dir)) {
    $item = Get-Item -LiteralPath $part -Force -ErrorAction Stop
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        Deny 'mobile_key_directory_untrusted'
    }
}
$allowed = @($sid.Value,'S-1-5-18','S-1-5-32-544')
function VerifyAcl([string]$name, [switch]$EmptyAllowed) {
    $item = Get-Item -LiteralPath $name -Force -ErrorAction Stop
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        Deny 'mobile_key_file_untrusted'
    }
    $acl = Get-Acl -LiteralPath $name -ErrorAction Stop
    if (-not $acl.AreAccessRulesProtected -or
        $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value) {
        Deny 'mobile_key_acl_untrusted'
    }
    $ownerAllowed = $false
    foreach ($ace in $acl.Access) {
        if ($ace.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow) {
            $account = $ace.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
            if ($account -cnotin $allowed) { Deny 'mobile_key_acl_untrusted' }
            if ($account -ceq $sid.Value) { $ownerAllowed = $true }
        }
    }
    if (-not $ownerAllowed) { Deny 'mobile_key_acl_untrusted' }
    if ($EmptyAllowed) {
        if ($item.Length -ne 0) { Deny 'mobile_key_temp_not_empty' }
        return
    }
    if ($item.Length -lt 43 -or $item.Length -gt 45) { Deny 'mobile_key_size_invalid' }
    $text = [IO.File]::ReadAllText($name).TrimEnd([char[]]@(13,10))
    if ($text -cnotmatch '^[A-Za-z0-9_-]{43}$') { Deny 'mobile_key_invalid' }
    $decoded = [Convert]::FromBase64String($text.Replace('-','+').Replace('_','/') + '=')
    if ($decoded.Length -ne 32) { Deny 'mobile_key_invalid' }
}
if (-not $Create -and $PSCmdlet.ParameterSetName -cne 'Import') {
    if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
        Write-Output 'KTK_MOBILE_KEY_ABSENT'
        return
    }
    VerifyAcl $target
    Write-Output 'KTK_MOBILE_KEY_VERIFIED'
    return
}
if (Test-Path -LiteralPath $target) { Deny 'mobile_key_existing_not_overwritten' }
$tmp = $target + '.' + [guid]::NewGuid().ToString('N') + '.pending'
$made = $false
try {
    $stream = [IO.File]::Open($tmp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $stream.Dispose()
    $made = $true
    $acl = New-Object Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true,$false)
    $acl.SetOwner($sid)
    foreach ($principal in $allowed) {
        $principalSid = [Security.Principal.SecurityIdentifier]::new($principal)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($principalSid,
            [Security.AccessControl.FileSystemRights]::FullControl,
            [Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $tmp -AclObject $acl -ErrorAction Stop
    VerifyAcl $tmp -EmptyAllowed
    if ($PSCmdlet.ParameterSetName -ceq 'Import') {
        if ($ImportKey.Length -ne 32) { Deny 'mobile_key_import_invalid' }
        # In-process original-user caller only; never pass plaintext via MCP.
        $bytes = [byte[]]$ImportKey.Clone()
    } else {
        $bytes = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    }
    $key = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
    try { [IO.File]::WriteAllText($tmp,$key,[Text.Encoding]::ASCII) }
    finally { [Array]::Clear($bytes,0,$bytes.Length); $key = $null }
    VerifyAcl $tmp
    if (Test-Path -LiteralPath $target) { Deny 'mobile_key_existing_not_overwritten' }
    [IO.File]::Move($tmp,$target)
    $made = $false
    VerifyAcl $target
    Write-Output 'KTK_MOBILE_KEY_CREATED'
} finally {
    if ($made -and (Test-Path -LiteralPath $tmp -PathType Leaf)) {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
}
