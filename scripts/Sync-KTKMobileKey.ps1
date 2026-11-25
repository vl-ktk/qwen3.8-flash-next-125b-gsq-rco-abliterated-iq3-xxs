# Run only after separate owner approval, under the original medium-integrity
# Windows user. Default is read-only. Never accepts arbitrary URLs or worker names.
[CmdletBinding(DefaultParameterSetName='Inspect')]
param(
    [Parameter(ParameterSetName='Sync')][switch]$Sync,
    [Parameter(ParameterSetName='Sync')][Security.SecureString]$CloudflareApiToken,
    [Parameter(ParameterSetName='PairingPrepare',Mandatory=$true)][switch]$PreparePairing,
    [Parameter(ParameterSetName='PairingImport',Mandatory=$true)][switch]$ImportPairing,
    [Parameter(ParameterSetName='PairingImport',Mandatory=$true)][string]$PairingId,
    [Parameter(ParameterSetName='PairingImport',Mandatory=$true)][string]$Ciphertext,
    [Parameter(ParameterSetName='Inspect')][switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$keyState = & (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly
function Encode-Base64Url([byte[]]$bytes) {
    return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
}
function Get-PairingName([string]$id) {
    if ($id -cnotmatch '^[a-f0-9]{48}$') { throw 'mobile_pairing_id_invalid' }
    $created = [Convert]::ToInt64($id.Substring(0,16),16)
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($created -lt ($now - 1800000) -or $created -gt $now) { throw 'mobile_pairing_expired' }
    return ('KTKQwenMobilePairing-' + $id)
}
if ($PreparePairing -or $ImportPairing) {
    if ($keyState -cne 'KTK_MOBILE_KEY_ABSENT') { throw 'mobile_pairing_existing_key_not_overwritten' }
    $provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
    $cng = $null; $rsa = $null; $plain = $null; $bytes = $null
    try {
        if ($PreparePairing) {
            $id = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString('x16') + [guid]::NewGuid().ToString('N')
            $parameters = [Security.Cryptography.CngKeyCreationParameters]::new()
            $parameters.Provider = $provider
            $parameters.ExportPolicy = [Security.Cryptography.CngExportPolicies]::None
            $parameters.KeyUsage = [Security.Cryptography.CngKeyUsages]::Decryption
            $parameters.KeyCreationOptions = [Security.Cryptography.CngKeyCreationOptions]::None
            $parameters.Parameters.Add([Security.Cryptography.CngProperty]::new('Length',[BitConverter]::GetBytes([int]3072),[Security.Cryptography.CngPropertyOptions]::None))
            $cng = [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa,(Get-PairingName $id),$parameters)
            $rsa = [Security.Cryptography.RSACng]::new($cng)
            if ($rsa.KeySize -ne 3072 -or $cng.IsMachineKey -or $cng.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None) { throw 'mobile_pairing_key_untrusted' }
            $public = $rsa.ExportParameters($false)
            $n = Encode-Base64Url $public.Modulus
            $e = Encode-Base64Url $public.Exponent
            if ($n -cnotmatch '^[A-Za-z0-9_-]{512}$' -or $e -cne 'AQAB') { throw 'mobile_pairing_public_invalid' }
            [ordered]@{pairing_id=$id;n=$n;e=$e} | ConvertTo-Json -Compress
            return
        }
        if ($Ciphertext -cnotmatch '^[A-Za-z0-9_-]{512}$') { throw 'mobile_pairing_ciphertext_invalid' }
        $cng = [Security.Cryptography.CngKey]::Open((Get-PairingName $PairingId),$provider,[Security.Cryptography.CngKeyOpenOptions]::None)
        $rsa = [Security.Cryptography.RSACng]::new($cng)
        if ($rsa.KeySize -ne 3072 -or $cng.IsMachineKey -or $cng.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None) { throw 'mobile_pairing_key_untrusted' }
        $sealed = [Convert]::FromBase64String($Ciphertext.Replace('-','+').Replace('_','/'))
        $plain = $rsa.Decrypt($sealed,[Security.Cryptography.RSAEncryptionPadding]::OaepSHA256)
        $text = [Text.Encoding]::ASCII.GetString($plain)
        $prefix = 'KTK-MOBILE-PAIRING-v1:' + $PairingId + ':'
        if (-not $text.StartsWith($prefix,[StringComparison]::Ordinal)) { throw 'mobile_pairing_context_invalid' }
        $encoded = $text.Substring($prefix.Length)
        if ($encoded -cnotmatch '^[A-Za-z0-9_-]{43}$') { throw 'mobile_pairing_key_invalid' }
        $bytes = [Convert]::FromBase64String($encoded.Replace('-','+').Replace('_','/') + '=')
        if ($bytes.Length -ne 32 -or (Encode-Base64Url $bytes) -cne $encoded) { throw 'mobile_pairing_key_invalid' }
        & (Join-Path $root 'Provision-KTKMobileKey.ps1') -ImportKey $bytes | Out-Null
        if ((& (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly) -cne 'KTK_MOBILE_KEY_VERIFIED') { throw 'mobile_pairing_import_unverified' }
        $rsa.Dispose(); $rsa = $null
        # Only the generated one-time key, never existing mobile/history keys.
        $cng.Delete()
        Write-Output 'KTK_MOBILE_PAIRING_IMPORTED'
        return
    } catch { throw 'mobile_pairing_failed_no_secret_disclosed' }
    finally {
        if ($plain) { [Array]::Clear($plain,0,$plain.Length) }
        if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
        $text = $null; $encoded = $null
        if ($rsa) { $rsa.Dispose() }
        if ($cng) { $cng.Dispose() }
    }
}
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
