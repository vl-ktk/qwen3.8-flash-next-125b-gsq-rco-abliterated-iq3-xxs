# One-time privileged bootstrap. Installer UAC approves this exact KTK helper;
# subsequent authenticated KTK releases are applied by its own SYSTEM service.
param([switch]$Live, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ([bool]$Live -eq [bool]$CheckOnly) { throw 'choose_live_or_check_only' }
$source = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $source 'Verify-KTKPackage.ps1') | Out-Null
$required = @('bin\node.exe','bin\WinSW.exe','runtime\remote-update.mjs','runtime\pc-maintenance.mjs','runtime\pc-updater-staging.mjs','runtime\local-ai-remote.mjs','runtime\local-ai-acceptance-remote.mjs','runtime\mobile-setup-remote.mjs','runtime\mobile-setup-native.mjs','runtime\origin-auth.mjs',
  'runtime\Run-KTKUpdater.mjs','Run-KTKRemoteUpdate.ps1','services\KTKQwenUpdater.xml')
foreach ($file in $required) { if (-not (Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) { throw 'updater_payload_incomplete' } }
if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 19045) { throw 'updater_windows_10_22h2_required' }
if ($CheckOnly) { Write-Output 'KTK updater payload verified, no Windows service touched.'; return }
if (-not [Environment]::Is64BitProcess) { throw 'updater_native_x64_required' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'updater_admin_required' }
$root = Join-Path $env:ProgramFiles 'KTK\Updater'
$data = Join-Path $env:ProgramData 'KTK\Updater'
$gateway = Join-Path $env:ProgramData 'KTK\QwenMCP\secrets\gateway.key'
if (-not (Test-Path -LiteralPath $gateway -PathType Leaf)) { throw 'updater_requires_enrolled_mcp' }
function Set-KTKPublicJobAcl {
    $public = Join-Path $data 'public'
    if (Test-Path -LiteralPath $public) {
        if (-not (Test-Path -LiteralPath $public -PathType Container) -or
            ([IO.File]::GetAttributes($public) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'updater_public_directory_untrusted' }
    } else { New-Item -ItemType Directory -Path $public -ErrorAction Stop | Out-Null }
    & icacls.exe $public '/inheritance:r' '/grant:r' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'updater_public_acl_failed' }
    # /grant:r replaces only listed trustees. On Windows 11 the newly created
    # directory can retain unrelated explicit grants, so remove those first.
    $permitted = @('S-1-5-18','S-1-5-32-544','S-1-5-32-545')
    $acl = Get-Acl -LiteralPath $public
    if (-not $acl.AreAccessRulesProtected) { throw 'updater_public_acl_untrusted' }
    foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($ace.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
            $ace.IdentityReference.Value -notin $permitted) {
            & icacls.exe $public '/remove:g' ('*' + $ace.IdentityReference.Value) | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'updater_public_acl_failed' }
        }
    }
    $acl = Get-Acl -LiteralPath $public
    foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($ace.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
            $ace.IdentityReference.Value -notin $permitted) { throw 'updater_public_acl_untrusted' }
    }
}
function Assert-OwnedUpdaterDirectory([string]$Folder) {
    if (-not (Test-Path -LiteralPath $Folder -PathType Container) -or
        ([IO.File]::GetAttributes($Folder) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'updater_directory_untrusted' }
    foreach ($item in (Get-ChildItem -LiteralPath $Folder -Recurse -Force)) {
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'updater_link_untrusted' }
    }
    foreach ($needed in @('KTKQwenUpdater.exe','KTKQwenUpdater.xml','bin\node.exe','runtime\remote-update.mjs','runtime\Run-KTKUpdater.mjs','Run-KTKRemoteUpdate.ps1')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Folder $needed) -PathType Leaf)) { throw 'updater_directory_incomplete' }
    }
}
function Assert-UpdaterReady {
    $ready = $false
    for ($i=0; $i -lt 20; $i++) {
        if ((Get-Service -Name 'KTKQwenUpdater' -ErrorAction Stop).Status -ne 'Running') { break }
        $tcp = New-Object Net.Sockets.TcpClient
        try {
            $attempt = $tcp.BeginConnect('127.0.0.1', 18765, $null, $null)
            if ($attempt.AsyncWaitHandle.WaitOne(1000)) { $tcp.EndConnect($attempt); $ready = $true; break }
        } catch { } finally { $tcp.Close() }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'updater_health_failed' }
}
$existing = Get-CimInstance -ClassName Win32_Service -Filter "Name='KTKQwenUpdater'"
if ($existing) {
    $expected = Join-Path $root 'KTKQwenUpdater.exe'
    if ($existing.PathName.Trim().Trim('"') -ine $expected -or $existing.StartName -notmatch 'LocalSystem$' -or
        -not (Test-Path -LiteralPath (Join-Path $root 'runtime\remote-update.mjs') -PathType Leaf)) { throw 'updater_existing_service_not_owned' }
    Assert-OwnedUpdaterDirectory $root
    $previous = Join-Path $env:ProgramFiles 'KTK\Updater.previous'
    if (Test-Path -LiteralPath $previous) { Assert-OwnedUpdaterDirectory $previous }
    $stage = Join-Path $env:ProgramFiles ('KTK\Updater.stage-' + [guid]::NewGuid().ToString('N'))
    $failed = Join-Path $env:ProgramFiles ('KTK\Updater.failed-' + [guid]::NewGuid().ToString('N'))
    $moved = $false
    try {
        # Stage and lock down the complete verified replacement BEFORE taking
        # the currently working SYSTEM updater offline.
        New-Item -ItemType Directory -Path (Join-Path $stage 'runtime') -Force -ErrorAction Stop | Out-Null
        New-Item -ItemType Directory -Path (Join-Path $stage 'bin') -Force -ErrorAction Stop | Out-Null
        foreach ($file in @('remote-update.mjs','pc-maintenance.mjs','pc-updater-staging.mjs','local-ai-remote.mjs','local-ai-acceptance-remote.mjs','mobile-setup-remote.mjs','mobile-setup-native.mjs','origin-auth.mjs','Run-KTKUpdater.mjs')) {
            Copy-Item -LiteralPath (Join-Path $source ('runtime\' + $file)) -Destination (Join-Path $stage ('runtime\' + $file)) -ErrorAction Stop
        }
        Copy-Item -LiteralPath (Join-Path $source 'bin\node.exe') -Destination (Join-Path $stage 'bin\node.exe') -ErrorAction Stop
        Copy-Item -LiteralPath (Join-Path $source 'bin\WinSW.exe') -Destination (Join-Path $stage 'KTKQwenUpdater.exe') -ErrorAction Stop
        Copy-Item -LiteralPath (Join-Path $source 'services\KTKQwenUpdater.xml') -Destination (Join-Path $stage 'KTKQwenUpdater.xml') -ErrorAction Stop
        Copy-Item -LiteralPath (Join-Path $source 'Run-KTKRemoteUpdate.ps1') -Destination (Join-Path $stage 'Run-KTKRemoteUpdate.ps1') -ErrorAction Stop
        & icacls.exe $stage '/T' '/C' '/inheritance:r' '/grant:r' '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'updater_code_acl_failed' }
        Assert-OwnedUpdaterDirectory $stage
        Stop-Service -Name 'KTKQwenUpdater' -ErrorAction Stop
        (Get-Service -Name 'KTKQwenUpdater').WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
        if (Test-Path -LiteralPath $previous) { Remove-Item -LiteralPath $previous -Recurse -Force -ErrorAction Stop }
        [IO.Directory]::Move($root, $previous)
        $moved = $true
        [IO.Directory]::Move($stage, $root)
        Start-Service -Name 'KTKQwenUpdater' -ErrorAction Stop
        Assert-UpdaterReady
        Set-KTKPublicJobAcl
        Write-Output 'KTK updater upgraded and healthy. Previous code kept for rollback.'
    } catch {
        $failure = $_
        if ($moved) {
            try { Stop-Service -Name 'KTKQwenUpdater' -ErrorAction SilentlyContinue } catch { }
            try { (Get-Service -Name 'KTKQwenUpdater').WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30)) } catch { }
            if (Test-Path -LiteralPath $root) { [IO.Directory]::Move($root, $failed) }
            [IO.Directory]::Move($previous, $root)
        }
        try {
            Start-Service -Name 'KTKQwenUpdater' -ErrorAction Stop
            Assert-UpdaterReady
            Write-Output 'KTK_UPDATER_RECOVERY_OK'
        } catch { Write-Output 'KTK_UPDATER_RECOVERY_FAILED' }
        throw $failure
    } finally {
        if (Test-Path -LiteralPath $stage -PathType Container) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    }
    return
}
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $data)) { throw 'unrecognized_updater_directory' }
$stage = Join-Path $env:ProgramFiles ('KTK\Updater.stage-' + [guid]::NewGuid().ToString('N'))
$installed = $false
$activated = $false
try {
    New-Item -ItemType Directory -Path (Join-Path $stage 'runtime') -Force -ErrorAction Stop | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $stage 'bin') -Force -ErrorAction Stop | Out-Null
    foreach ($file in @('remote-update.mjs','pc-maintenance.mjs','pc-updater-staging.mjs','local-ai-remote.mjs','local-ai-acceptance-remote.mjs','mobile-setup-remote.mjs','mobile-setup-native.mjs','origin-auth.mjs','Run-KTKUpdater.mjs')) {
        Copy-Item -LiteralPath (Join-Path $source ('runtime\' + $file)) -Destination (Join-Path $stage ('runtime\' + $file)) -ErrorAction Stop
    }
    Copy-Item -LiteralPath (Join-Path $source 'bin\node.exe') -Destination (Join-Path $stage 'bin\node.exe') -ErrorAction Stop
    Copy-Item -LiteralPath (Join-Path $source 'bin\WinSW.exe') -Destination (Join-Path $stage 'KTKQwenUpdater.exe') -ErrorAction Stop
    Copy-Item -LiteralPath (Join-Path $source 'services\KTKQwenUpdater.xml') -Destination (Join-Path $stage 'KTKQwenUpdater.xml') -ErrorAction Stop
    Copy-Item -LiteralPath (Join-Path $source 'Run-KTKRemoteUpdate.ps1') -Destination (Join-Path $stage 'Run-KTKRemoteUpdate.ps1') -ErrorAction Stop
    & icacls.exe $stage '/T' '/C' '/inheritance:r' '/grant:r' '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'updater_code_acl_failed' }
    New-Item -ItemType Directory -Path $data -ErrorAction Stop | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $data 'logs') -ErrorAction Stop | Out-Null
    & icacls.exe $data '/T' '/C' '/inheritance:r' '/grant:r' '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'updater_data_acl_failed' }
    Set-KTKPublicJobAcl
    [IO.Directory]::Move($stage, $root)
    & (Join-Path $root 'KTKQwenUpdater.exe') install
    if ($LASTEXITCODE -ne 0) { throw ('updater_service_install_failed_exit_{0}' -f $LASTEXITCODE) }
    $installed = $true
    Start-Service -Name 'KTKQwenUpdater' -ErrorAction Stop
    $activated = $true
    & sc.exe config KTKQwenUpdater start= delayed-auto | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'updater_autostart_failed' }
    Write-Output 'KTK restricted SYSTEM updater installed and running on localhost.'
} catch {
    if ($installed) {
        try { Stop-Service -Name 'KTKQwenUpdater' -ErrorAction SilentlyContinue } catch { }
        try { & (Join-Path $root 'KTKQwenUpdater.exe') uninstall | Out-Null } catch { }
    }
    # Only fresh owned directories created by this invocation may be removed.
    foreach ($dir in @($stage,$root,$data)) {
        if (Test-Path -LiteralPath $dir -PathType Container) {
            if (([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) -eq 0) { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
        }
    }
    throw
}
