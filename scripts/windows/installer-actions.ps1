[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('pre-install', 'post-install', 'uninstall', 'rollback')]
  [string]$Action,
  [string]$PackageDir = '',
  [switch]$IsUpgrade,
  [string]$PreviousVersion = '',
  [string]$LogFile = '',
  [string]$FirewallRuleName = 'MovieCatalog-Private-LAN',
  [string]$ExpectedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'service-common.ps1')

$Script:UpgradeStatePath = Join-Path ([System.IO.Path]::GetTempPath()) 'MovieCatalog-Installer-UpgradeState.json'

function Write-ActionLog([string]$Level, [string]$Message) {
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] [$Level] $Message"
  if (-not [string]::IsNullOrWhiteSpace($LogFile)) {
    try {
      $parent = Split-Path -Path $LogFile -Parent
      if (-not [string]::IsNullOrWhiteSpace($parent) -and -not (Test-Path -LiteralPath $parent -PathType Container)) {
        $null = New-Item -ItemType Directory -Path $parent -Force
      }
      Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
    } catch {
      # Best-effort log append
    }
  }
  if ($Level -eq 'ERROR') {
    [Console]::Error.WriteLine($line)
  } else {
    [Console]::Out.WriteLine($line)
  }
}

function Fail-Action([string]$Message) {
  throw $Message
}

function Assert-WindowsX64 {
  if ($env:OS -ne 'Windows_NT') {
    Fail-Action 'MovieCatalog Windows installer actions require Windows.'
  }
  $arch = [string]$env:PROCESSOR_ARCHITECTURE
  $wowArch = [string]$env:PROCESSOR_ARCHITEW6432
  if (-not [Environment]::Is64BitOperatingSystem -or ($arch -ne 'AMD64' -and $wowArch -ne 'AMD64')) {
    Fail-Action "MovieCatalog requires 64-bit Windows (x64). Detected architecture: '$arch' (WOW64='$wowArch', Is64BitOS=$([Environment]::Is64BitOperatingSystem))."
  }
}

function Resolve-TargetDir([string]$Dir) {
  if ([string]::IsNullOrWhiteSpace($Dir)) {
    $Dir = Split-Path -Path $PSScriptRoot -Parent
  }
  return [System.IO.Path]::GetFullPath($Dir).TrimEnd('\')
}

function Invoke-ChildPs1([string]$ScriptPath, [hashtable]$Params, [string]$Label) {
  if (-not (Test-Path -LiteralPath $ScriptPath -PathType Leaf)) {
    Fail-Action "Required script missing for ${Label}: $ScriptPath"
  }
  try {
    $global:LASTEXITCODE = 0
    $out = @(& $ScriptPath @Params 2>&1)
    $code = [int]$LASTEXITCODE
  } catch {
    $detail = ($_ | Out-String).Trim()
    Fail-Action "$Label threw an exception: $detail"
  }
  $joined = (($out | ForEach-Object { [string]$_ }) -join "`n").Trim()
  if ($code -ne 0) {
    Fail-Action "$Label failed (exit $code): $joined"
  }
  return $joined
}

function Get-ProcessesUnderDirectory([string]$ProcessName, [string]$RootDir) {
  $normRoot = ([System.IO.Path]::GetFullPath($RootDir).TrimEnd('\')) + '\'
  $matches = @()
  $procs = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='$ProcessName'" -ErrorAction SilentlyContinue)
  foreach ($p in $procs) {
    $exe = [string]$p.ExecutablePath
    if ([string]::IsNullOrWhiteSpace($exe)) { continue }
    $normExe = [System.IO.Path]::GetFullPath($exe)
    if ($normExe.StartsWith($normRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
      $matches += [ordered]@{
        ProcessId = [int]$p.ProcessId
        ExecutablePath = $normExe
      }
    }
  }
  return ,$matches
}

function Stop-PackageTrayProcesses([string]$RootDir) {
  $trayProcs = Get-ProcessesUnderDirectory -ProcessName 'MovieCatalog.Tray.exe' -RootDir $RootDir
  if ($trayProcs.Count -eq 0) {
    return 0
  }

  Write-ActionLog 'INFO' "Closing $($trayProcs.Count) running MovieCatalog.Tray.exe instance(s) under '$RootDir'..."
  foreach ($tp in $trayProcs) {
    try {
      $procObj = Get-Process -Id $tp.ProcessId -ErrorAction SilentlyContinue
      if ($null -ne $procObj) {
        $null = $procObj.CloseMainWindow()
      }
    } catch { }
  }

  $deadline = (Get-Date).AddSeconds(5)
  while ((Get-Date) -lt $deadline) {
    $still = Get-ProcessesUnderDirectory -ProcessName 'MovieCatalog.Tray.exe' -RootDir $RootDir
    if ($still.Count -eq 0) {
      return $trayProcs.Count
    }
    Start-Sleep -Milliseconds 200
  }

  $remaining = Get-ProcessesUnderDirectory -ProcessName 'MovieCatalog.Tray.exe' -RootDir $RootDir
  foreach ($tp in $remaining) {
    Write-ActionLog 'INFO' "Stopping remaining installed Tray process PID $($tp.ProcessId) ($($tp.ExecutablePath))."
    try {
      Stop-Process -Id $tp.ProcessId -Force -ErrorAction SilentlyContinue
    } catch { }
  }

  $confirmDeadline = (Get-Date).AddSeconds(5)
  while ((Get-Date) -lt $confirmDeadline) {
    $after = Get-ProcessesUnderDirectory -ProcessName 'MovieCatalog.Tray.exe' -RootDir $RootDir
    if ($after.Count -eq 0) {
      return $trayProcs.Count
    }
    Start-Sleep -Milliseconds 200
  }
  $final = Get-ProcessesUnderDirectory -ProcessName 'MovieCatalog.Tray.exe' -RootDir $RootDir
  $pids = ($final | ForEach-Object { $_.ProcessId }) -join ', '
  Fail-Action "MovieCatalog.Tray.exe under '$RootDir' did not exit (remaining PIDs: $pids)."
}

function Wait-PackagePipeHostExit([string]$RootDir, [int]$TimeoutSec = 10) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $procs = Get-ProcessesUnderDirectory -ProcessName 'MovieCatalog.PipeHost.exe' -RootDir $RootDir
    if ($procs.Count -eq 0) {
      return
    }
    Start-Sleep -Milliseconds 250
  }
  $remaining = Get-ProcessesUnderDirectory -ProcessName 'MovieCatalog.PipeHost.exe' -RootDir $RootDir
  $pids = ($remaining | ForEach-Object { $_.ProcessId }) -join ', '
  Fail-Action "Timed out after ${TimeoutSec}s waiting for MovieCatalog.PipeHost.exe under '$RootDir' to exit (remaining PIDs: $pids)."
}

function Resolve-PreFlightPort([int]$PreservedPort = 0) {
  if ($PreservedPort -gt 0) {
    if ($PreservedPort -lt 1 -or $PreservedPort -gt 65535) {
      Fail-Action "Preserved service port '$PreservedPort' is outside valid range 1..65535."
    }
    return $PreservedPort
  }

  $configPath = Join-Path $env:ProgramData 'MovieCatalog\config.json'
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    return 3000
  }

  $raw = [System.IO.File]::ReadAllText($configPath, [System.Text.Encoding]::UTF8)
  if ($raw.Length -gt 0 -and $raw[0] -eq [char]0xFEFF) {
    $raw = $raw.Substring(1)
  }
  if ([string]::IsNullOrWhiteSpace($raw)) {
    Fail-Action "Existing configuration file '$configPath' is empty or invalid JSON. Fix or remove it before installing."
  }

  try {
    $parsed = $raw | ConvertFrom-Json -ErrorAction Stop
  } catch {
    Fail-Action "Existing configuration file '$configPath' contains invalid JSON: $_"
  }

  if ($null -eq $parsed -or ($parsed -is [System.Array]) -or ($parsed -is [string]) -or ($parsed -is [ValueType])) {
    Fail-Action "Existing configuration file '$configPath' must be a JSON object."
  }

  $portProp = $parsed.PSObject.Properties['port']
  if ($null -eq $portProp -or $null -eq $portProp.Value -or [string]::IsNullOrWhiteSpace([string]$portProp.Value)) {
    return 3000
  }

  $portVal = 0
  if (-not [int]::TryParse([string]$portProp.Value, [ref]$portVal) -or $portVal -lt 1 -or $portVal -gt 65535) {
    return 3000
  }
  return $portVal
}

function Invoke-TrayVerifyStartup([string]$TrayExePath) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $TrayExePath
  $psi.Arguments = '--verify-startup'
  $psi.WorkingDirectory = Split-Path -Path $TrayExePath -Parent
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    if (-not $proc.Start()) {
      return [ordered]@{ ok = $false; exitCode = -1; error = "Failed to start $TrayExePath --verify-startup"; payload = $null }
    }
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit(20000)) {
      try { $proc.Kill() } catch { }
      return [ordered]@{ ok = $false; exitCode = -1; error = 'Timed out after 20s waiting for Tray --verify-startup'; payload = $null }
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    $exitCode = $proc.ExitCode
  } finally {
    $proc.Dispose()
  }

  if ($exitCode -ne 0) {
    return [ordered]@{ ok = $false; exitCode = $exitCode; error = "Exit $exitCode. Stdout='$stdout' Stderr='$stderr'"; payload = $null }
  }
  $lines = @(([string]$stdout) -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($lines.Count -eq 0) {
    return [ordered]@{ ok = $false; exitCode = $exitCode; error = "Empty stdout from Tray --verify-startup. Stderr='$stderr'"; payload = $null }
  }
  $lastLine = ([string]$lines[$lines.Count - 1]).Trim()
  try {
    $payload = $lastLine | ConvertFrom-Json -ErrorAction Stop
    return [ordered]@{ ok = $true; exitCode = 0; error = ''; payload = $payload; raw = $lastLine }
  } catch {
    return [ordered]@{ ok = $false; exitCode = $exitCode; error = "Invalid JSON '$lastLine': $_"; payload = $null }
  }
}

function Get-ServiceLogTail([int]$MaxLines = 30) {
  $logDir = Join-Path $env:ProgramData 'MovieCatalog\logs'
  if (-not (Test-Path -LiteralPath $logDir -PathType Container)) {
    return '<no ProgramData logs directory>'
  }
  $files = @(Get-ChildItem -LiteralPath $logDir -Filter '*.log' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 3)
  if ($files.Count -eq 0) {
    return '<no log files>'
  }
  $chunks = @()
  foreach ($f in $files) {
    try {
      $tail = @(Get-Content -LiteralPath $f.FullName -Tail $MaxLines -ErrorAction SilentlyContinue)
      $chunks += "--- $($f.Name) ---`n$($tail -join "`n")"
    } catch { }
  }
  return ($chunks -join "`n")
}

function Wait-HttpConfigReady([int]$Port, [int]$TimeoutSec = 25) {
  $url = "http://127.0.0.1:$Port/api/config"
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $lastErr = ''
  while ((Get-Date) -lt $deadline) {
    try {
      $req = [System.Net.HttpWebRequest]::Create($url)
      $req.Method = 'GET'
      $req.Timeout = 3000
      $req.ReadWriteTimeout = 3000
      $resp = $req.GetResponse()
      try {
        $statusCode = [int]$resp.StatusCode
        $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        try {
          $content = $sr.ReadToEnd()
        } finally {
          $sr.Dispose()
        }
      } finally {
        $resp.Close()
      }
      if ($statusCode -eq 200 -and -not [string]::IsNullOrWhiteSpace($content)) {
        $json = $content | ConvertFrom-Json -ErrorAction Stop
        if ($null -ne $json -and -not [string]::IsNullOrWhiteSpace([string]$json.version)) {
          return $json
        }
      }
    } catch {
      $lastErr = $_.Exception.Message
    }
    Start-Sleep -Milliseconds 300
  }
  Fail-Action "Timed out after ${TimeoutSec}s waiting for HTTP readiness at $url (last error: $lastErr)."
}

function Wait-TrayPipeReady([string]$TrayExePath, [int]$TimeoutSec = 30) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $lastSummary = '<no response>'
  while ((Get-Date) -lt $deadline) {
    $probe = Invoke-TrayVerifyStartup -TrayExePath $TrayExePath
    if ($probe.ok -and $null -ne $probe.payload) {
      $p = $probe.payload
      $lastSummary = [string]$probe.raw
      if ([bool]$p.verifyStartupOk -and
          [bool]$p.singleInstanceOk -and
          ([string]$p.scmState -eq 'Running') -and
          [bool]$p.appReady -and
          [bool]$p.pipeAvailable) {
        return $p
      }
    } else {
      $lastSummary = [string]$probe.error
    }
    Start-Sleep -Milliseconds 500
  }
  Fail-Action "Timed out after ${TimeoutSec}s waiting for Tray/Named Pipe readiness via '$TrayExePath --verify-startup' (last probe: $lastSummary)."
}

function Remove-UpgradeStateFile {
  if (Test-Path -LiteralPath $Script:UpgradeStatePath -PathType Leaf) {
    Remove-Item -LiteralPath $Script:UpgradeStatePath -Force -ErrorAction SilentlyContinue
  }
}

try {
Assert-Administrator "installer-actions.ps1 -Action $Action"
Assert-WindowsX64

$targetDir = Resolve-TargetDir -Dir $PackageDir

switch ($Action) {
  'pre-install' {
    Write-ActionLog 'INFO' "Running pre-install checks for target directory '$targetDir' (IsUpgrade=$IsUpgrade, PreviousVersion='$PreviousVersion')."
    Remove-UpgradeStateFile

    $expectedServiceExe = Join-Path $targetDir 'service\MovieCatalogService.exe'
    $existingSvc = Get-MovieCatalogServiceInfo
    $servicePreExisted = $false
    $preservedPort = 0

    if ($null -ne $existingSvc) {
      Assert-NoForeignServiceCollision -ServiceInfo $existingSvc -ExpectedServiceExe $expectedServiceExe
      $servicePreExisted = $true

      $existingXml = Join-Path $targetDir 'service\MovieCatalogService.xml'
      $xmlSettings = Read-ServiceXmlSettings -ServiceXmlPath $existingXml
      $parsedPort = 0
      if (-not [string]::IsNullOrWhiteSpace($xmlSettings.Port) -and [int]::TryParse($xmlSettings.Port, [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
        $preservedPort = $parsedPort
      }

      if ($existingSvc.State -ne 'Stopped') {
        Write-ActionLog 'INFO' "Stopping existing MovieCatalogService (state=$($existingSvc.State)) cleanly before file replacement..."
        $existingStopScript = Join-Path $targetDir 'service\stop-service.ps1'
        if (Test-Path -LiteralPath $existingStopScript -PathType Leaf) {
          $null = Invoke-ChildPs1 -ScriptPath $existingStopScript -Params @{ PackageDir = $targetDir } -Label 'stop-service.ps1 (pre-install)'
        } elseif (Test-Path -LiteralPath $expectedServiceExe -PathType Leaf) {
          $stopRes = Invoke-NativeCommand -FilePath $expectedServiceExe -Arguments @('stopwait')
          if ($stopRes.ExitCode -ne 0) {
            $recheck = Get-MovieCatalogServiceInfo
            if ($null -ne $recheck -and $recheck.State -ne 'Stopped') {
              Fail-Action "Failed to stop existing MovieCatalogService before upgrade (exit $($stopRes.ExitCode)): $($stopRes.Text)"
            }
          }
          $null = Wait-ServiceState -ExpectedState 'Stopped' -TimeoutSec 20
        } else {
          Fail-Action "Existing MovieCatalogService is in state '$($existingSvc.State)' but neither stop-service.ps1 nor MovieCatalogService.exe was found under '$targetDir'."
        }
      } else {
        Write-ActionLog 'INFO' 'Existing MovieCatalogService is already Stopped.'
      }

      Wait-PackageServerExit -PackageRoot $targetDir -TimeoutSec 10
      Wait-PackagePipeHostExit -RootDir $targetDir -TimeoutSec 10
    }

    if (Test-Path -LiteralPath $targetDir -PathType Container) {
      $null = Stop-PackageTrayProcesses -RootDir $targetDir
      Wait-PackageServerExit -PackageRoot $targetDir -TimeoutSec 10
      Wait-PackagePipeHostExit -RootDir $targetDir -TimeoutSec 10
    }

    # Pre-flight port validation & occupancy check before files are copied/replaced
    $preFlightPort = Resolve-PreFlightPort -PreservedPort $preservedPort
    if (Test-TcpPortInUse -Port $preFlightPort) {
      Fail-Action "Cannot install MovieCatalog: TCP port $preFlightPort is already in use by another process. Stop the conflicting process or change the port in %ProgramData%\MovieCatalog\config.json and re-run setup."
    }

    $stateObj = [ordered]@{
      servicePreExisted = $servicePreExisted
      preservedPort = $preservedPort
      previousVersion = $PreviousVersion
      targetDir = $targetDir
      timestampUtc = (Get-Date).ToUniversalTime().ToString('o')
    }
    Write-Utf8NoBom -Path $Script:UpgradeStatePath -Content (($stateObj | ConvertTo-Json -Depth 4) + "`n")
    Write-ActionLog 'INFO' "Pre-install checks passed (servicePreExisted=$servicePreExisted, port=$preFlightPort available)."
    exit 0
  }

  'post-install' {
    Write-ActionLog 'INFO' "Running post-install setup in '$targetDir' (IsUpgrade=$IsUpgrade, PreviousVersion='$PreviousVersion')."

    $paths = Resolve-PackagePaths -PackageDir $targetDir
    $null = Assert-ValidWinSwBinary -ServiceExe $paths.ServiceExe -ExpectedSha256 $ExpectedWinSwSha256

    $trayExe = Join-Path $targetDir 'tray\MovieCatalog.Tray.exe'
    $pipeHostExe = Join-Path $targetDir 'app\native\MovieCatalog.PipeHost.exe'
    $installSvcScript = Join-Path $targetDir 'service\install-service.ps1'
    $startSvcScript = Join-Path $targetDir 'service\start-service.ps1'
    $stopSvcScript = Join-Path $targetDir 'service\stop-service.ps1'
    $uninstallSvcScript = Join-Path $targetDir 'service\uninstall-service.ps1'
    $firewallScript = Join-Path $targetDir 'service\manage-firewall.ps1'
    $trayInstallScript = Join-Path $targetDir 'tray\install-tray-startup.ps1'
    $trayUninstallScript = Join-Path $targetDir 'tray\uninstall-tray-startup.ps1'
    $manifestPath = Join-Path $targetDir 'manifest.json'

    foreach ($req in @($trayExe, $pipeHostExe, $installSvcScript, $startSvcScript, $stopSvcScript, $uninstallSvcScript, $firewallScript, $trayInstallScript, $trayUninstallScript, $manifestPath)) {
      if (-not (Test-Path -LiteralPath $req -PathType Leaf)) {
        Fail-Action "Installed package is incomplete; missing required file: $req"
      }
    }

    $preservedPort = 0
    $servicePreExisted = ($null -ne (Get-MovieCatalogServiceInfo))
    if (Test-Path -LiteralPath $Script:UpgradeStatePath -PathType Leaf) {
      try {
        $st = Get-Content -LiteralPath $Script:UpgradeStatePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -ne $st) {
          if ($st.PSObject.Properties['preservedPort'] -and [int]$st.preservedPort -gt 0) {
            $preservedPort = [int]$st.preservedPort
          }
          if ($st.PSObject.Properties['servicePreExisted'] -and [bool]$st.servicePreExisted) {
            $servicePreExisted = $true
          }
        }
      } catch { }
      Remove-UpgradeStateFile
    }

    $isFreshInstall = (-not $IsUpgrade) -and (-not $servicePreExisted)
    $serviceRegisteredByUs = $false
    $firewallAppliedByUs = $false
    $serviceStartedByUs = $false

    try {
      # 1. Register / reconcile service, ProgramData dirs (preserving existing files), ACLs, and narrow BU SCM SDDL
      $installParams = @{
        PackageDir = $targetDir
        ExpectedWinSwSha256 = $ExpectedWinSwSha256
      }
      if ($preservedPort -gt 0) {
        $installParams['Port'] = $preservedPort
      }
      $installOut = Invoke-ChildPs1 -ScriptPath $installSvcScript -Params $installParams -Label 'install-service.ps1'
      $serviceRegisteredByUs = $isFreshInstall
      Write-ActionLog 'INFO' "install-service.ps1 succeeded: $installOut"

      # 2. Configure dedicated Private-only Windows Firewall rule on strictly resolved configured port
      $fwParams = @{
        Action = 'ensure'
        PackageDir = $targetDir
        RuleName = $FirewallRuleName
      }
      if ($preservedPort -gt 0) {
        $fwParams['Port'] = $preservedPort
      }
      $fwOut = Invoke-ChildPs1 -ScriptPath $firewallScript -Params $fwParams -Label 'manage-firewall.ps1 -Action ensure'
      $firewallAppliedByUs = $true
      $fwJson = $fwOut | ConvertFrom-Json
      $resolvedPort = [int]$fwJson.port
      Write-ActionLog 'INFO' "Firewall rule '$FirewallRuleName' reconciled for Private profile TCP port $resolvedPort."

      # 3. Verify port is not occupied before starting service
      $svcBeforeStart = Get-MovieCatalogServiceInfo
      if ($null -eq $svcBeforeStart -or $svcBeforeStart.State -ne 'Running') {
        if (Test-TcpPortInUse -Port $resolvedPort) {
          throw "TCP port $resolvedPort is already bound by another process. Stop the conflicting process and retry."
        }
      }

      # 4. Start MovieCatalogService
      $startOut = Invoke-ChildPs1 -ScriptPath $startSvcScript -Params @{
        PackageDir = $targetDir
        ExpectedWinSwSha256 = $ExpectedWinSwSha256
      } -Label 'start-service.ps1'
      $serviceStartedByUs = $true
      Write-ActionLog 'INFO' "start-service.ps1 succeeded: $startOut"

      # 5. Bounded readiness wait: real HTTP /api/config + Tray/Named Pipe probe
      $httpCfg = Wait-HttpConfigReady -Port $resolvedPort -TimeoutSec 25
      Write-ActionLog 'INFO' "HTTP readiness verified on 127.0.0.1:$resolvedPort (version=$($httpCfg.version))."

      $trayProbe = Wait-TrayPipeReady -TrayExePath $trayExe -TimeoutSec 30
      Write-ActionLog 'INFO' "Tray & Named Pipe readiness verified (scmState=$($trayProbe.scmState), appReady=$($trayProbe.appReady), pipeAvailable=$($trayProbe.pipeAvailable), port=$($trayProbe.port))."

      exit 0
    } catch {
      $errMsg = $_.Exception.Message
      $logTail = Get-ServiceLogTail -MaxLines 25
      Write-ActionLog 'ERROR' "Post-install failed: $errMsg`nRecent service logs:`n$logTail"

      # Stop broken service if we started it
      if ($serviceStartedByUs -and (Test-Path -LiteralPath $stopSvcScript -PathType Leaf)) {
        try {
          Write-ActionLog 'INFO' 'Stopping MovieCatalogService after post-install failure...'
          $global:LASTEXITCODE = 0
          $null = & $stopSvcScript -PackageDir $targetDir 2>&1
        } catch { }
      }

      # Roll back ONLY our own changes on fresh install; NEVER delete %ProgramData%\MovieCatalog
      if ($isFreshInstall) {
        if ($firewallAppliedByUs -and (Test-Path -LiteralPath $firewallScript -PathType Leaf)) {
          try {
            Write-ActionLog 'INFO' "Rolling back firewall rule '$FirewallRuleName'..."
            $global:LASTEXITCODE = 0
            $null = & $firewallScript -Action remove -RuleName $FirewallRuleName 2>&1
          } catch { }
        }
        if ($serviceRegisteredByUs -and (Test-Path -LiteralPath $uninstallSvcScript -PathType Leaf)) {
          try {
            Write-ActionLog 'INFO' 'Rolling back freshly registered MovieCatalogService...'
            $global:LASTEXITCODE = 0
            $null = & $uninstallSvcScript -PackageDir $targetDir 2>&1
          } catch { }
        }
        Write-ActionLog 'INFO' 'Fresh-install rollback completed (ProgramData user data was never deleted).'
      } else {
        Write-ActionLog 'INFO' 'Upgrade failure left ProgramData user data untouched and stopped the unhealthy service.'
      }
      exit 1
    }
  }

  'rollback' {
    Write-ActionLog 'INFO' "Running explicit installer rollback for '$targetDir' (IsUpgrade=$IsUpgrade)."
    $uninstallSvcScript = Join-Path $targetDir 'service\uninstall-service.ps1'
    $firewallScript = Join-Path $targetDir 'service\manage-firewall.ps1'
    $stopSvcScript = Join-Path $targetDir 'service\stop-service.ps1'

    if (-not $IsUpgrade) {
      if (Test-Path -LiteralPath $firewallScript -PathType Leaf) {
        try {
          $global:LASTEXITCODE = 0
          $null = & $firewallScript -Action remove -RuleName $FirewallRuleName 2>&1
        } catch { }
      }
      if (Test-Path -LiteralPath $uninstallSvcScript -PathType Leaf) {
        try {
          $global:LASTEXITCODE = 0
          $null = & $uninstallSvcScript -PackageDir $targetDir 2>&1
        } catch { }
      }
      Write-ActionLog 'INFO' 'Fresh-install rollback finished; %ProgramData%\MovieCatalog preserved.'
    } else {
      if (Test-Path -LiteralPath $stopSvcScript -PathType Leaf) {
        try {
          $global:LASTEXITCODE = 0
          $null = & $stopSvcScript -PackageDir $targetDir 2>&1
        } catch { }
      }
      Write-ActionLog 'INFO' 'Upgrade rollback stopped service and preserved %ProgramData%\MovieCatalog.'
    }
    exit 0
  }

  'uninstall' {
    Write-ActionLog 'INFO' "Running uninstall cleanup for '$targetDir' (ProgramData will be preserved)."
    $uninstallSvcScript = Join-Path $targetDir 'service\uninstall-service.ps1'
    $trayUninstallScript = Join-Path $targetDir 'tray\uninstall-tray-startup.ps1'
    $firewallScript = Join-Path $targetDir 'service\manage-firewall.ps1'

    # 1. Close running MovieCatalog.Tray.exe from this install directory
    $null = Stop-PackageTrayProcesses -RootDir $targetDir

    # 2. Gracefully stop and unregister MovieCatalogService
    if (Test-Path -LiteralPath $uninstallSvcScript -PathType Leaf) {
      $uninstOut = Invoke-ChildPs1 -ScriptPath $uninstallSvcScript -Params @{ PackageDir = $targetDir } -Label 'uninstall-service.ps1'
      Write-ActionLog 'INFO' "uninstall-service.ps1 succeeded: $uninstOut"
    }
    Wait-PackagePipeHostExit -RootDir $targetDir -TimeoutSec 10

    # 3. Remove HKCU tray startup entry (ours only)
    if (Test-Path -LiteralPath $trayUninstallScript -PathType Leaf) {
      $trayOut = Invoke-ChildPs1 -ScriptPath $trayUninstallScript -Params @{} -Label 'uninstall-tray-startup.ps1'
      Write-ActionLog 'INFO' "uninstall-tray-startup.ps1 succeeded: $trayOut"
    }

    # 4. Remove ONLY our dedicated Windows Firewall rule
    if (Test-Path -LiteralPath $firewallScript -PathType Leaf) {
      $fwOut = Invoke-ChildPs1 -ScriptPath $firewallScript -Params @{
        Action = 'remove'
        RuleName = $FirewallRuleName
      } -Label 'manage-firewall.ps1 -Action remove'
      Write-ActionLog 'INFO' "manage-firewall.ps1 -Action remove succeeded: $fwOut"
    }

    # 5. Explicitly preserve %ProgramData%\MovieCatalog
    $programDataDir = Join-Path $env:ProgramData 'MovieCatalog'
    Write-ActionLog 'INFO' "Uninstall cleanup complete. User data under '$programDataDir' was preserved."
    exit 0
  }
}
} catch {
  $unhandled = ($_ | Out-String).Trim()
  Write-ActionLog 'ERROR' "Unhandled failure in installer-actions.ps1 -Action $Action : $unhandled"
  exit 1
}
