# Read-only safety gate for resuming an interrupted FIRST enrollment.
# Never restarts an existing installation or overwrites any credentials.
param([Parameter(Mandatory=$true)][string]$Root, [Parameter(Mandatory=$true)][string]$Data)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

foreach ($folder in @($Root, $Data, (Join-Path $Data 'secrets'), (Join-Path $Data 'state'))) {
    if (-not (Test-Path -LiteralPath $folder -PathType Container)) { throw 'staged_directory_missing' }
    if (([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'staged_directory_link_denied' }
}
$manifest = Join-Path $Root 'MANIFEST.json'
if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw 'staged_manifest_missing' }
$version = (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).package_version
if ($version -notin @('0.18.2','0.18.3','0.18.4','0.18.5','0.18.6','0.18.7','0.18.8','0.18.9','0.18.10','0.18.11','0.18.12','0.18.13','0.18.14','0.18.15','0.18.16','0.18.17','0.18.18','0.18.19','0.18.20','0.18.21','0.18.22','0.18.23','0.18.24','0.18.25','0.18.26','0.18.27','0.18.28','0.18.29','0.18.30','0.18.31','0.18.32','0.18.33','0.18.34','0.18.35','0.18.36','0.18.37','0.18.38','0.18.39','0.18.40','0.18.41','0.18.42','0.18.43','0.18.44','0.18.45','0.18.46','0.18.47','0.18.48','0.18.49','0.18.50','0.18.51','0.18.52','0.18.53','0.18.54','0.18.55','0.18.56','0.18.57','0.18.58','0.18.59','0.18.60','0.18.61','0.18.62','0.18.63','0.18.64','0.18.65','0.18.66','0.18.67','0.18.68','0.18.69','0.18.70','0.18.71','0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79')) { throw 'staged_version_not_resumable' }
# Verify using THIS verified installer script; never execute the installed
# verification script before checking it for tampering.
$checksums = Join-Path $Root 'SHA256SUMS.txt'
if (-not (Test-Path -LiteralPath $checksums -PathType Leaf)) { throw 'staged_checksums_missing' }
if (([IO.File]::GetAttributes($checksums) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'staged_file_link_denied' }
$count = 0
foreach ($line in [IO.File]::ReadAllLines($checksums)) {
    if ($line -cnotmatch '^([a-f0-9]{64})  ([A-Za-z0-9][A-Za-z0-9_./-]{0,180})$') { throw 'staged_checksums_invalid' }
    $expectedHash = $Matches[1]
    $relative = $Matches[2]
    if ($relative -match '(^|/)\.\.(/|$)|//') { throw 'staged_checksums_invalid' }
    $parts = $relative.Split('/')
    $cursor = $Root
    for ($i=0; $i -lt $parts.Length - 1; $i++) {
        $cursor = Join-Path $cursor $parts[$i]
        if (-not (Test-Path -LiteralPath $cursor -PathType Container)) { throw 'staged_file_missing' }
        if (([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'staged_file_link_denied' }
    }
    $file = Join-Path $Root ($relative.Replace('/', [IO.Path]::DirectorySeparatorChar))
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'staged_file_missing' }
    if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'staged_file_link_denied' }
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expectedHash) { throw 'staged_checksum_mismatch' }
    $count++
}
if ($count -lt 34) { throw 'staged_checksums_incomplete' }

foreach ($name in @('KTKQwenMCP','KTKQwenTunnel')) {
    $service = Get-CimInstance -ClassName Win32_Service -Filter ("Name='{0}'" -f $name)
    $expected = Join-Path $Root ($name + '.exe')
    if (-not $service -or $service.PathName.Trim().Trim('"') -ine $expected -or $service.StartName -notmatch 'LocalService$') { throw 'staged_service_ownership_mismatch' }
    if ($service.State -ne 'Stopped' -or $service.StartMode -ne 'Manual') { throw 'staged_service_state_mismatch' }
}
foreach ($file in @((Join-Path $Data 'secrets\device-identity.json'), (Join-Path $Data 'state\emergency.lock'))) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'staged_required_file_missing' }
    if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'staged_file_link_denied' }
}
foreach ($file in @((Join-Path $Data 'secrets\gateway.key'), (Join-Path $Data 'secrets\tunnel.token'), (Join-Path $Data 'state\enrollment.json'))) {
    if (Test-Path -LiteralPath $file) { throw 'staged_partial_enrollment_needs_repair' }
}
Write-Output ('KTK resumable staged enrollment OK: ' + $version)
