# Fixed task handoff for the 0.18.79 updater. Dot-sourced only from a verified package.
function Get-KTKMobileListeners([int]$Port) {
    @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object LocalPort -eq $Port)
}

function Assert-KTKMobileInferenceIdle([string]$KtkRoot) {
    if (@(Get-KTKMobileListeners 18764).Count -ne 0) { throw 'user_runner_mobile_inference_active' }
    $strata = (Join-Path $KtkRoot 'Strata') + '\'
    $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'python.exe' OR Name = 'pythonw.exe' OR Name LIKE 'strata%.exe'" -ErrorAction Stop)
    foreach ($process in $processes) {
        if ([string]::IsNullOrEmpty($process.ExecutablePath) -or $process.ExecutablePath.StartsWith($strata, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'user_runner_mobile_inference_unverified'
        }
    }
}

function Get-KTKMobileTaskSid([string]$Name) {
    if ($Name -match '^S-1-') { return ([Security.Principal.SecurityIdentifier]::new($Name)).Value }
    return ([Security.Principal.NTAccount]::new($Name)).Translate([Security.Principal.SecurityIdentifier]).Value
}

function Assert-KTKMobileTaskPackage([string]$Public, [string]$Version) {
    $root = Join-Path $Public ('release-' + $Version)
    $allowed = @('S-1-5-18','S-1-5-32-544')
    $mask = [long]0xD0156
    foreach ($p in @((Split-Path (Split-Path $Public -Parent) -Parent),(Split-Path $Public -Parent),$Public,$root,
            (Join-Path $root 'bin'),(Join-Path $root 'runtime'),(Join-Path $root 'runtime\mobile-panel'),
            (Join-Path $root 'MANIFEST.json'),(Join-Path $root 'bin\node.exe'),(Join-Path $root 'runtime\mobile-panel\launcher.mjs'))) {
        $item = Get-Item -LiteralPath $p -Force -ErrorAction Stop
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'user_runner_mobile_release_untrusted' }
        $acl = Get-Acl -LiteralPath $p -ErrorAction Stop
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin $allowed) { throw 'user_runner_mobile_release_untrusted' }
        foreach ($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
            if ($ace.AccessControlType -eq 'Allow' -and (([long]$ace.FileSystemRights -band $mask) -ne 0) -and
                $ace.IdentityReference.Value -cnotin $allowed) { throw 'user_runner_mobile_release_untrusted' }
        }
    }
    $manifest = Get-Content -LiteralPath (Join-Path $root 'MANIFEST.json') -Raw | ConvertFrom-Json
    if ($manifest.schema -ne 1 -or $manifest.target -cne 'windows-x64' -or $manifest.package_version -cne $Version) {
        throw 'user_runner_mobile_release_untrusted'
    }
    foreach ($relative in @('bin/node.exe','runtime/mobile-panel/launcher.mjs')) {
        $files = @($manifest.files | Where-Object path -CEQ $relative)
        if ($files.Count -ne 1 -or (Get-FileHash -LiteralPath (Join-Path $root $relative) -Algorithm SHA256).Hash.ToLowerInvariant() -cne $files[0].sha256) {
            throw 'user_runner_mobile_release_untrusted'
        }
    }
    return $root
}

function Assert-KTKMobileTaskDefinition($Definition, [string]$Sid, [string]$Root) {
    if ($Definition.Principal.LogonType -ne 3 -or $Definition.Principal.RunLevel -ne 0 -or
        (Get-KTKMobileTaskSid $Definition.Principal.UserId) -cne $Sid -or $Definition.Actions.Count -ne 1 -or
        $Definition.Triggers.Count -ne 1 -or $Definition.Triggers.Item(1).Type -ne 9 -or
        (Get-KTKMobileTaskSid $Definition.Triggers.Item(1).UserId) -cne $Sid -or
        $Definition.Settings.ExecutionTimeLimit -cne 'PT0S' -or $Definition.Settings.MultipleInstances -ne 2 -or
        $Definition.Settings.AllowDemandStart -ne $true) { throw 'user_runner_mobile_listener_untrusted' }
    $action = $Definition.Actions.Item(1)
    if ($action.Type -ne 0 -or $action.WorkingDirectory -cne $Root -or $action.Path -cne (Join-Path $Root 'bin\node.exe') -or
        $action.Arguments -cne ('"' + (Join-Path $Root 'runtime\mobile-panel\launcher.mjs') + '"')) {
        throw 'user_runner_mobile_listener_untrusted'
    }
}

function Start-KTKVerifiedMobileTask($Task, [string]$Sid, [string]$Root) {
    Assert-KTKMobileTaskDefinition $Task.Definition $Sid $Root
    if (-not $Task.Enabled) { throw 'mobile_startup_task_disabled' }
    # Ask Task Scheduler to run the already verified interactive task. Its
    # IgnoreNew policy covers a listener started concurrently by logon.
    $running = $Task.Run($null)
    if ($null -eq $running) { throw 'mobile_startup_run_unconfirmed' }
}

function Assert-KTKMobileListenerProcess($Listener, [string]$Sid, [string]$PackageRoot) {
    if ($Listener.LocalAddress -cne '127.0.0.1') { throw 'user_runner_mobile_listener_untrusted' }
    $node = [Regex]::Escape((Join-Path $PackageRoot 'bin\node.exe'))
    $entry = [Regex]::Escape((Join-Path $PackageRoot 'runtime\mobile-panel\launcher.mjs'))
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [uint32]$Listener.OwningProcess) -ErrorAction Stop
    if ($null -eq $process -or $process.ExecutablePath -ine (Join-Path $PackageRoot 'bin\node.exe') -or
        $process.CommandLine -notmatch ('^(?:"' + $node + '"|' + $node + ')\s+(?:"' + $entry + '"|' + $entry + ')\s*$') -or
        (Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop).Sid -cne $Sid) {
        throw 'user_runner_mobile_listener_untrusted'
    }
}

function Get-KTKMobileHandoff([string]$Sid, [string]$KtkRoot) {
    $name = 'KTKQwenMobilePanel'
    $registered = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object TaskName -CEQ $name)
    if ($registered.Count -eq 0) {
        if (@(Get-KTKMobileListeners 18767).Count -ne 0) { throw 'user_runner_mobile_panel_running' }
        return $null
    }
    if ($registered.Count -ne 1 -or $registered[0].State -notin @('Ready','Running')) { throw 'user_runner_mobile_listener_untrusted' }
    $public = Join-Path $env:ProgramData 'KTK\Updater\public'
    $path = [string]$registered[0].Actions[0].WorkingDirectory
    $version = @('0.18.72','0.18.73','0.18.74','0.18.75','0.18.76','0.18.77','0.18.78','0.18.79').Where({ $path -ceq (Join-Path $public ('release-' + $_)) })
    if ($version.Count -ne 1) { throw 'user_runner_mobile_listener_untrusted' }
    $old = Assert-KTKMobileTaskPackage $public $version[0]
    $next = Assert-KTKMobileTaskPackage $public '0.18.79'
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $folder = $scheduler.GetFolder('\')
    $task = $folder.GetTask($name)
    Assert-KTKMobileTaskDefinition $task.Definition $Sid $old
    $running = $registered[0].State -eq 'Running'
    $instances = $task.GetInstances(0)
    if (-not $task.Enabled -or $instances.Count -ne [int]$running) { throw 'user_runner_mobile_listener_untrusted' }
    $listeners = @(Get-KTKMobileListeners 18767)
    if ($listeners.Count -ne [int]$running) { throw 'user_runner_mobile_listener_untrusted' }
    if ($running) { Assert-KTKMobileListenerProcess $listeners[0] $Sid $old }
    Assert-KTKMobileInferenceIdle $KtkRoot
    return @{Name=$name;Folder=$folder;Task=$task;Old=$old;Next=$next;Sid=$Sid;Root=$KtkRoot;
        Xml=$task.Xml;Sddl=$task.GetSecurityDescriptor(7);WasRunning=$running;Touched=$false;Lease=$null}
}

function Suspend-KTKMobileListener($Handoff) {
    $socket = [Net.Sockets.Socket]::new([Net.Sockets.AddressFamily]::InterNetwork,[Net.Sockets.SocketType]::Stream,[Net.Sockets.ProtocolType]::Tcp)
    $Handoff.Lease = $socket
    $socket.ExclusiveAddressUse = $true
    try { $socket.Bind([Net.IPEndPoint]::new([Net.IPAddress]::Loopback,18764)) }
    catch { throw 'user_runner_mobile_inference_active' }
    Assert-KTKMobileInferenceIdle $Handoff.Root
    $task = $Handoff.Folder.GetTask($Handoff.Name)
    if ($task.Xml -cne $Handoff.Xml -or $task.GetSecurityDescriptor(7) -cne $Handoff.Sddl -or
        $task.GetInstances(0).Count -ne [int]$Handoff.WasRunning) { throw 'user_runner_mobile_listener_changed' }
    if ($Handoff.WasRunning) {
        $listeners = @(Get-KTKMobileListeners 18767)
        if ($listeners.Count -ne 1) { throw 'user_runner_mobile_listener_changed' }
        Assert-KTKMobileListenerProcess $listeners[0] $Handoff.Sid $Handoff.Old
        $Handoff.Touched = $true
        $task.Stop(0)
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        if ($task.GetInstances(0).Count -eq 0 -and @(Get-KTKMobileListeners 18767).Count -eq 0) {
            Assert-KTKMobileInferenceIdle $Handoff.Root
            return
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'user_runner_mobile_listener_stop_unconfirmed'
}

function Complete-KTKMobileHandoff($Handoff) {
    Assert-KTKMobileInferenceIdle $Handoff.Root
    $task = $Handoff.Folder.GetTask($Handoff.Name)
    $definition = $task.Definition
    Assert-KTKMobileTaskDefinition $definition $Handoff.Sid $Handoff.Old
    if ($task.Xml -cne $Handoff.Xml -or -not $task.Enabled -or $task.GetInstances(0).Count -ne 0 -or @(Get-KTKMobileListeners 18767).Count -ne 0 -or
        $task.GetSecurityDescriptor(7) -cne $Handoff.Sddl) { throw 'user_runner_mobile_listener_changed' }
    $action = $definition.Actions.Item(1)
    $action.Path = Join-Path $Handoff.Next 'bin\node.exe'
    $action.Arguments = '"' + (Join-Path $Handoff.Next 'runtime\mobile-panel\launcher.mjs') + '"'
    $action.WorkingDirectory = $Handoff.Next
    # TASK_UPDATE | TASK_DONT_ADD_PRINCIPAL_ACE | TASK_IGNORE_REGISTRATION_TRIGGERS.
    # Leave the existing descriptor in place. SYSTEM must not submit the
    # original user's owner/group as a new security assignment.
    $Handoff.Touched = $true
    try {
        $updated = $Handoff.Folder.RegisterTaskDefinition($Handoff.Name,$definition,52,$Handoff.Sid,$null,3,$null)
    } catch {
        $cause = $_.Exception
        while ($cause.InnerException) { $cause = $cause.InnerException }
        switch ('{0:x8}' -f $cause.HResult) {
            '80070005' { throw 'user_runner_mobile_listener_registration_denied' }
            '8007051b' { throw 'user_runner_mobile_listener_registration_owner' }
            '80070057' { throw 'user_runner_mobile_listener_registration_invalid' }
            default { throw 'user_runner_mobile_listener_registration_com_failed' }
        }
    }
    Assert-KTKMobileTaskDefinition $updated.Definition $Handoff.Sid $Handoff.Next
    if (-not $updated.Enabled -or $updated.GetSecurityDescriptor(7) -cne $Handoff.Sddl) {
        throw 'user_runner_mobile_listener_registration_unverified'
    }
}

function Restore-KTKMobileHandoff($Handoff) {
    if (-not $Handoff.Touched) { return }
    $task = $Handoff.Folder.GetTask($Handoff.Name)
    $path = $task.Definition.Actions.Item(1).WorkingDirectory
    if ($path -cnotin @($Handoff.Old,$Handoff.Next) -or $task.GetSecurityDescriptor(7) -cne $Handoff.Sddl) {
        throw 'user_runner_mobile_listener_rollback_required'
    }
    Assert-KTKMobileTaskDefinition $task.Definition $Handoff.Sid $path
    $restored = $task
    if ($task.Xml -cne $Handoff.Xml) {
        if ($path -cne $Handoff.Next -or $task.GetInstances(0).Count -ne 0) { throw 'user_runner_mobile_listener_rollback_required' }
        $restored = $Handoff.Folder.RegisterTask($Handoff.Name,$Handoff.Xml,52,$Handoff.Sid,$null,3,$null)
    }
    Assert-KTKMobileTaskDefinition $restored.Definition $Handoff.Sid $Handoff.Old
    if (-not $restored.Enabled -or $restored.GetSecurityDescriptor(7) -cne $Handoff.Sddl) {
        throw 'user_runner_mobile_listener_rollback_required'
    }
    if ($Handoff.WasRunning -and $restored.GetInstances(0).Count -eq 0) { $null = $restored.Run($null) }
}
