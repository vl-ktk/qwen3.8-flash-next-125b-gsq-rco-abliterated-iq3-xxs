# Run only after separate owner approval, under the original medium-integrity
# Windows user. Default is read-only. Never accepts arbitrary URLs or worker names.
[CmdletBinding(DefaultParameterSetName='Inspect')]
param(
    [Parameter(ParameterSetName='Sync')][switch]$Sync,
    [Parameter(ParameterSetName='Sync')][Security.SecureString]$CloudflareApiToken,
    [Parameter(ParameterSetName='Inspect')][switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly | Out-Null
$keyFile = Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA 'KTK') 'LocalAI') 'mobile-origin.key'
if (-not (Test-Path -LiteralPath $keyFile -PathType Leaf)) { throw 'mobile_sync_key_absent' }
if (-not $Sync) { Write-Output 'KTK_MOBILE_KEY_SYNC_PLAN_ONLY'; return }
if (-not $CloudflareApiToken) { $CloudflareApiToken = Read-Host 'Cloudflare token: Workers Scripts Write for the Qwen account' -AsSecureString }
$base = 'https://api.cloudflare.com/client/v4/accounts/11e9863342745bfdb203486f289e0145/workers/scripts/qwen125b-mobile'
$pointer = [IntPtr]::Zero
$headers = $null
$secret = $null
$body = $null
try {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($CloudflareApiToken)
    $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ([string]::IsNullOrWhiteSpace($token)) { throw 'invalid_token' }
    $headers = @{ Authorization = 'Bearer ' + $token }
    $token = $null
    # Refuse to create an unrelated worker or overwrite an already synchronized
    # key. Key rotation needs a distinct workflow that re-encrypts the history.
    $existing = Invoke-RestMethod -Method Get -Uri ($base + '/secrets') -Headers $headers -MaximumRedirection 0
    if (-not $existing.success) { throw 'worker_unavailable' }
    if (@($existing.result | Where-Object { $_.name -ceq 'QWEN_MOBILE_SHARED_KEY' }).Count -ne 0) {
        throw 'existing_key_not_overwritten'
    }
    $secret = [IO.File]::ReadAllText($keyFile).TrimEnd([char[]]@(13,10))
    if ($secret -cnotmatch '^[A-Za-z0-9_-]{43}$') { throw 'invalid_key' }
    $body = @{ name='QWEN_MOBILE_SHARED_KEY'; type='secret_text'; text=$secret } | ConvertTo-Json -Compress
    $response = Invoke-RestMethod -Method Put -Uri ($base + '/secrets') -Headers $headers -Body $body -ContentType 'application/json' -MaximumRedirection 0
    if (-not $response.success) { throw 'sync_rejected' }
    Write-Output 'KTK_MOBILE_KEY_SYNCED'
} catch {
    # Never print HTTP request/headers/body or the upstream exception.
    throw 'mobile_key_sync_failed_no_secret_disclosed'
} finally {
    $secret = $null; $body = $null; $headers = $null; $CloudflareApiToken = $null
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}
