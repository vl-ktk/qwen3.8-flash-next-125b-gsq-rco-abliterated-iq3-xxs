# Native Windows CNG test on an isolated CI fixture. The protected writer
# is replaced only inside this fixture: no ALEX state, real secret or network.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -cne 'true') { throw 'ci_only' }
$folder = Join-Path $env:RUNNER_TEMP ('ktk-cng-pair-' + [guid]::NewGuid().ToString('N'))
$pair = $null; $rsa = $null; $cng = $null; $pub = $null
$provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
$oldFixture = $env:KTK_CNG_TEST_FIXTURE
try {
    New-Item -ItemType Directory -Path $folder -ErrorAction Stop | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\scripts\Sync-KTKMobileKey.ps1') -Destination $folder
    $sync = Join-Path $folder 'Sync-KTKMobileKey.ps1'
    $env:KTK_CNG_TEST_FIXTURE = $folder
    # Fixed synthetic test bytes only. The production ACL writer is covered
    # by its own original-user checks and is not invoked on the CI account.
    @'
param([switch]$CheckOnly,[byte[]]$ImportKey)
$ErrorActionPreference='Stop'
if (-not $env:KTK_CNG_TEST_FIXTURE) { throw 'fixture_missing' }
$p=Join-Path $env:KTK_CNG_TEST_FIXTURE 'imported.marker'
if ($CheckOnly) {
    if (Test-Path -LiteralPath $p -PathType Leaf) { 'KTK_MOBILE_KEY_VERIFIED' } else { 'KTK_MOBILE_KEY_ABSENT' }
    return
}
if ($ImportKey.Length -ne 32 -or [Convert]::ToBase64String($ImportKey) -cne [Convert]::ToBase64String([byte[]](1..32))) { throw 'fixture_bytes_mismatch' }
[IO.File]::WriteAllText($p,'synthetic_import_ok')
'KTK_MOBILE_KEY_CREATED'
'@ | Set-Content -LiteralPath (Join-Path $folder 'Provision-KTKMobileKey.ps1') -Encoding UTF8
    $pair = & $sync -PreparePairing | ConvertFrom-Json
    if ($pair.pairing_id -cnotmatch '^[a-f0-9]{48}$' -or $pair.n -cnotmatch '^[A-Za-z0-9_-]{512}$' -or $pair.e -cne 'AQAB') { throw 'public_pair_invalid' }
    $name = 'KTKQwenMobilePairing-' + $pair.pairing_id
    $cng = [Security.Cryptography.CngKey]::Open($name,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)
    if ($cng.IsMachineKey -or $cng.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None) { throw 'private_key_policy_invalid' }
    $rsa = [Security.Cryptography.RSACng]::new($cng)
    $privateExported = $false
    try { $null = $rsa.ExportParameters($true); $privateExported = $true } catch {}
    if ($privateExported) { throw 'private_key_exported' }
    $rsa.Dispose(); $rsa=$null; $cng.Dispose(); $cng=$null
    # Rebuild the public RSA key from only the exported fields, as Cloudflare does.
    $params = New-Object Security.Cryptography.RSAParameters
    $params.Modulus = [Convert]::FromBase64String($pair.n.Replace('-','+').Replace('_','/'))
    $params.Exponent = [Convert]::FromBase64String($pair.e)
    # Windows PowerShell 5.1 RSA.Create() may select legacy CSP without OAEP-SHA256.
    $pub = [Security.Cryptography.RSACng]::new(3072)
    $pub.ImportParameters($params)
    if ($pub.KeySize -ne 3072) { throw 'public_key_size_invalid' }
    $dummy = [Convert]::ToBase64String([byte[]](1..32)).TrimEnd('=').Replace('+','-').Replace('/','_')
    function Seal([string]$context) {
        $bytes = [Text.Encoding]::ASCII.GetBytes('KTK-MOBILE-PAIRING-v1:' + $context + ':' + $dummy)
        return [Convert]::ToBase64String($pub.Encrypt($bytes,[Security.Cryptography.RSAEncryptionPadding]::OaepSHA256)).TrimEnd('=').Replace('+','-').Replace('/','_')
    }
    $refused = $false
    try { & $sync -ImportPairing -PairingId $pair.pairing_id -Ciphertext (Seal ('a'*48)) | Out-Null }
    catch { $refused = $true }
    if (-not $refused -or (Test-Path -LiteralPath (Join-Path $folder 'imported.marker'))) { throw 'wrong_context_accepted' }
    if ((& $sync -ImportPairing -PairingId $pair.pairing_id -Ciphertext (Seal $pair.pairing_id)) -cne 'KTK_MOBILE_PAIRING_IMPORTED') { throw 'native_import_failed' }
    if (-not (Test-Path -LiteralPath (Join-Path $folder 'imported.marker'))) { throw 'fixture_import_missing' }
    if ([Security.Cryptography.CngKey]::Exists($name,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)) { throw 'pairing_key_not_consumed' }
    $refused=$false
    try { & $sync -PreparePairing | Out-Null } catch { $refused=$true }
    if (-not $refused) { throw 'existing_key_not_refused' }
    Write-Output 'PASS: native CNG RSA-3072 OAEP-SHA256, non-exportable key, context binding, fixed synthetic import, no overwrite.'
} finally {
    if ($rsa) { $rsa.Dispose() }
    if ($cng) { $cng.Dispose() }
    if ($pub) { $pub.Dispose() }
    if ($pair -and $pair.pairing_id -cmatch '^[a-f0-9]{48}$') {
        $name='KTKQwenMobilePairing-' + $pair.pairing_id
        if ([Security.Cryptography.CngKey]::Exists($name,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)) {
            $cleanup=[Security.Cryptography.CngKey]::Open($name,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)
            try { $cleanup.Delete() } finally { $cleanup.Dispose() }
        }
    }
    $env:KTK_CNG_TEST_FIXTURE=$oldFixture
    if (Test-Path -LiteralPath $folder -PathType Container) { Remove-Item -LiteralPath $folder -Recurse -Force }
}
