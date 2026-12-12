[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [int]$Port = 3000,
  [string]$ExpectedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Script:ServiceLogDir = Join-Path $env:ProgramData 'MovieCatalog\logs'

function Get-ServiceDiagnosticsTail([string]$LogDir, [int]$MaxLines = 40) {
  if ([string]::IsNullOrWhiteSpace($LogDir) -or -not (Test-Path -LiteralPath $LogDir -PathType Container)) {
    return "<service log dir not present: $LogDir>"
  }
  $sections = @()
  try {
    $appLogs = @(Get-ChildItem -LiteralPath $LogDir -Filter 'app-*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
    foreach ($f in ($appLogs | Select-Object -First 1)) {
      $lines = @(Get-Content -LiteralPath $f.FullName -Tail $MaxLines -ErrorAction SilentlyContinue)
      $pipeLines = @(Get-Content -LiteralPath $f.FullName -ErrorAction SilentlyContinue | Where-Object { $_ -match 'pipe-host|pipe-bridge' } | Select-Object -Last 20)
      $sections += "--- $($f.Name) (last $($lines.Count) lines) ---`n$($lines -join "`n")"
      if ($pipeLines.Count -gt 0) {
        $sections += "--- PipeBridge/PipeHost lines in $($f.Name) ---`n$($pipeLines -join "`n")"
      }
    }
    $svcLogs = @(Get-ChildItem -LiteralPath $LogDir -Filter 'MovieCatalogService*' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
    foreach ($sf in ($svcLogs | Select-Object -First 4)) {
      $sLines = @(Get-Content -LiteralPath $sf.FullName -Tail 30 -ErrorAction SilentlyContinue)
      if ($sLines.Count -gt 0) {
        $sections += "--- $($sf.Name) (last $($sLines.Count) lines) ---`n$($sLines -join "`n")"
      }
    }
  } catch {
    $sections += "<failed reading logs from ${LogDir}: $_>"
  }
  if ($sections.Count -eq 0) {
    return "<no log files found in $LogDir>"
  }
  return ($sections -join "`n")
}

function Fail([string]$Message) {
  if (Test-Path -LiteralPath $Script:ServiceLogDir -PathType Container) {
    $diagTail = Get-ServiceDiagnosticsTail -LogDir $Script:ServiceLogDir
    Write-Host "=== Service & PipeHost Log Diagnostics ($($Script:ServiceLogDir)) ==="
    Write-Host $diagTail
    Write-Host "=== End Service Log Diagnostics ==="
  }
  Write-Error $Message
  exit 1
}

function Wait-HttpReady([string]$Url, [int]$TimeoutSec = 25) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
      if ($null -ne $resp -and $resp.StatusCode -eq 200) {
        return $resp
      }
    } catch {
      Start-Sleep -Milliseconds 300
    }
  }
  Fail "Wait-HttpReady: timed out after ${TimeoutSec}s waiting for HTTP 200 at $Url"
}

function Get-ServiceSddl([string]$ServiceName, [string]$StepName) {
  $sdLines = @(& sc.exe sdshow $ServiceName 2>&1)
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    Fail "${StepName}: sc.exe sdshow '$ServiceName' failed (exit $exitCode): $($sdLines -join ' ')"
  }
  $raw = (($sdLines | ForEach-Object { if ($null -ne $_) { [string]$_ } else { '' } }) -join '').Trim()
  if ([string]::IsNullOrWhiteSpace($raw)) {
    Fail "${StepName}: sc.exe sdshow '$ServiceName' returned empty SDDL."
  }
  return $raw
}

function Invoke-ServiceJsonScript([string]$ScriptPath, [hashtable]$ScriptParams, [string]$StepName) {
  $global:LASTEXITCODE = 0
  if ($null -ne $ScriptParams -and $ScriptParams.Count -gt 0) {
    $outLines = @(& $ScriptPath @ScriptParams 2>&1)
  } else {
    $outLines = @(& $ScriptPath 2>&1)
  }
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    Fail "${StepName}: $(Split-Path -Leaf $ScriptPath) exited with code $exitCode. Output: $($outLines -join "`n")"
  }
  $nonEmpty = @($outLines | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
  if ($nonEmpty.Count -eq 0) {
    Fail "${StepName}: $(Split-Path -Leaf $ScriptPath) produced no output."
  }
  $rawJson = ([string]$nonEmpty[$nonEmpty.Count - 1]).Trim()
  try {
    $parsed = $rawJson | ConvertFrom-Json
  } catch {
    Fail "${StepName}: $(Split-Path -Leaf $ScriptPath) returned invalid JSON ('$rawJson'): $_"
  }
  if ($null -eq $parsed) {
    Fail "${StepName}: $(Split-Path -Leaf $ScriptPath) JSON parsed as null ('$rawJson')."
  }
  return $parsed
}

function Invoke-TrayVerifyStartup([string]$ExePath, [string]$StepName) {
  if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    Fail "${StepName}: Tray executable not found at $ExePath"
  }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $ExePath
  $psi.Arguments = '--verify-startup'
  $psi.WorkingDirectory = Split-Path -Path $ExePath -Parent
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    if (-not $proc.Start()) {
      Fail "${StepName}: failed to launch $ExePath --verify-startup."
    }
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit(20000)) {
      try { $proc.Kill() } catch { }
      Fail "${StepName}: MovieCatalog.Tray.exe --verify-startup timed out after 20s."
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    $exitCode = $proc.ExitCode
  } finally {
    $proc.Dispose()
  }

  if ($exitCode -ne 0) {
    Fail "${StepName}: MovieCatalog.Tray.exe --verify-startup exited with code $exitCode. Stdout: '$stdout' Stderr: '$stderr'"
  }
  $lines = @(([string]$stdout) -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($lines.Count -eq 0) {
    Fail "${StepName}: MovieCatalog.Tray.exe --verify-startup produced no stdout output (exit $exitCode). Stderr: '$stderr'"
  }
  $rawJson = ([string]$lines[$lines.Count - 1]).Trim()
  try {
    $parsed = $rawJson | ConvertFrom-Json
  } catch {
    Fail "${StepName}: MovieCatalog.Tray.exe --verify-startup returned invalid JSON ('$rawJson'): $_"
  }
  if ($null -eq $parsed) {
    Fail "${StepName}: MovieCatalog.Tray.exe --verify-startup parsed as null ('$rawJson')."
  }
  return [ordered]@{ Raw = $rawJson; Data = $parsed }
}

if ([string]::IsNullOrWhiteSpace($PackageDir)) {
  $PackageDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'MovieCatalog-Stage', 'MovieCatalog-Windows-x64')
}
if (-not (Test-Path -LiteralPath $PackageDir -PathType Container)) {
  Fail "Init: Package directory does not exist: $PackageDir"
}
$PackageDir = (Resolve-Path -LiteralPath $PackageDir).Path

$existingSvc = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
if ($null -ne $existingSvc) {
  Fail "Init: MovieCatalogService already exists on this runner ($($existingSvc.PathName)). Refusing to run destructive Tray integration verification."
}

$verifyRoot = Join-Path $env:SystemDrive 'MovieCatalog-TrayVerify'
$unprivWork = Join-Path $env:SystemDrive 'MovieCatalog-TrayUnpriv'
$programDataRoot = Join-Path $env:ProgramData 'MovieCatalog'
$programDataPreExisted = Test-Path -LiteralPath $programDataRoot

$tempUserName = 'mc_tray_std'
$createdTempUser = $false

foreach ($dir in @($verifyRoot, $unprivWork)) {
  if (Test-Path -LiteralPath $dir) {
    Remove-Item -LiteralPath $dir -Recurse -Force
  }
}
Copy-Item -LiteralPath $PackageDir -Destination $verifyRoot -Recurse -Force
$null = New-Item -ItemType Directory -Path $unprivWork -Force

$serviceDir = Join-Path $verifyRoot 'service'
$trayExe = Join-Path $verifyRoot 'tray\MovieCatalog.Tray.exe'
$installTrayStartup = Join-Path $verifyRoot 'tray\install-tray-startup.ps1'
$uninstallTrayStartup = Join-Path $verifyRoot 'tray\uninstall-tray-startup.ps1'
$installScript = Join-Path $serviceDir 'install-service.ps1'
$startScript = Join-Path $serviceDir 'start-service.ps1'
$stopScript = Join-Path $serviceDir 'stop-service.ps1'
$uninstallScript = Join-Path $serviceDir 'uninstall-service.ps1'

try {
  # Capture baseline SDDL of an unrelated Windows service so we can prove SCM changes are strictly scoped
  $baselineEventLogSddl = Get-ServiceSddl -ServiceName 'EventLog' -StepName 'Step 0 (baseline EventLog SDDL)'

  # 1. Install MovieCatalogService (stopped) and verify narrow SCM SDDL
  $installOut = Invoke-ServiceJsonScript -ScriptPath $installScript -ScriptParams @{ ExpectedWinSwSha256 = $ExpectedWinSwSha256 } -StepName 'Step 1 (install-service)'
  if (-not $installOut.ok -or $installOut.pipeName -ne 'MovieCatalogServicePipe') {
    Fail "Step 1 (install-service): expected ok=true and pipeName=MovieCatalogServicePipe, got: $($installOut | ConvertTo-Json -Compress)"
  }

  $mcSddl = Get-ServiceSddl -ServiceName 'MovieCatalogService' -StepName 'Step 1 (MovieCatalogService SDDL)'
  if ($mcSddl.IndexOf('(A;;CCLCSWRPWPLOCRRC;;;BU)', [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Fail "Step 1 (MovieCatalogService SDDL): expected narrow ACE '(A;;CCLCSWRPWPLOCRRC;;;BU)', actual SDDL: $mcSddl"
  }
  $buDaclMatches = [regex]::Matches($mcSddl, '\(A;;([^;]+);;;BU\)')
  foreach ($m in $buDaclMatches) {
    $rights = $m.Groups[1].Value
    if ($rights -match 'DC|WD|WO|SD|GA') {
      Fail "Step 1 (MovieCatalogService SDDL): BUILTIN\Users ACE grants excessive rights '$rights' in SDDL: $mcSddl"
    }
  }
  $afterEventLogSddl = Get-ServiceSddl -ServiceName 'EventLog' -StepName 'Step 1 (post-install EventLog SDDL)'
  if ($afterEventLogSddl -ne $baselineEventLogSddl) {
    Fail "Step 1 (EventLog SDDL): expected unchanged '$baselineEventLogSddl', actual '$afterEventLogSddl'"
  }

  # 2. Verify Tray startup probe while service is Stopped
  $stoppedProbeRes = Invoke-TrayVerifyStartup -ExePath $trayExe -StepName 'Step 2 (Tray probe while Stopped)'
  $stoppedProbe = $stoppedProbeRes.Data
  if (-not $stoppedProbe.verifyStartupOk -or $stoppedProbe.scmState -ne 'Stopped' -or $stoppedProbe.appReady) {
    Fail "Step 2 (Tray probe while Stopped): expected verifyStartupOk=true, scmState='Stopped', appReady=false; got: $($stoppedProbeRes.Raw)"
  }

  # 3. Start service and verify Tray probe reports Running + Ready + PipeAvailable
  $startOut = Invoke-ServiceJsonScript -ScriptPath $startScript -ScriptParams @{ ExpectedWinSwSha256 = $ExpectedWinSwSha256 } -StepName 'Step 3 (start-service)'
  if (-not $startOut.ok -or $startOut.state -ne 'Running') {
    Fail "Step 3 (start-service): expected ok=true, state='Running'; got: $($startOut | ConvertTo-Json -Compress)"
  }
  $null = Wait-HttpReady -Url "http://127.0.0.1:$Port/api/config" -TimeoutSec 25

  # Bounded wait (up to 30s) for PipeHost cold start & Named Pipe listener readiness after HTTP starts
  $pipeDeadline = (Get-Date).AddSeconds(30)
  $runningProbeRes = $null
  $runningProbe = $null
  $pipeReady = $false
  while ($true) {
    $runningProbeRes = Invoke-TrayVerifyStartup -ExePath $trayExe -StepName 'Step 3 (Tray probe while Running)'
    $runningProbe = $runningProbeRes.Data
    if (-not $runningProbe.verifyStartupOk) {
      Fail "Step 3 (Tray probe while Running): expected verifyStartupOk=true; got: $($runningProbeRes.Raw)"
    }
    if ($runningProbe.scmState -eq 'Running' -and $runningProbe.appReady -and $runningProbe.pipeAvailable) {
      $pipeReady = $true
      break
    }
    if ((Get-Date) -ge $pipeDeadline) {
      break
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $pipeReady) {
    Fail "Step 3 (Tray probe while Running): timed out after 30s waiting for verifyStartupOk=true, scmState='Running', appReady=true, pipeAvailable=true; last probe: $($runningProbeRes.Raw)"
  }

  # 4. Create temporary standard (non-admin) Windows local user and test unprivileged access end-to-end
  $unprivTempDir = Join-Path $unprivWork 'unpriv-temp'
  $unprivExtractDir = Join-Path $unprivWork 'dotnet-bundle-extract'
  $null = New-Item -ItemType Directory -Path $unprivTempDir -Force
  $null = New-Item -ItemType Directory -Path $unprivExtractDir -Force

  $icaclsOut = @(& icacls $unprivWork /grant '*S-1-5-32-545:(OI)(CI)(M)' /T /C 2>&1)
  if ($LASTEXITCODE -ne 0) {
    Fail "Step 4 (temp user setup): failed to grant BUILTIN\Users modify on '$unprivWork' (exit $LASTEXITCODE): $($icaclsOut -join ' ')"
  }

  $existingLocal = Get-LocalUser -Name $tempUserName -ErrorAction SilentlyContinue
  if ($null -ne $existingLocal) {
    Remove-LocalUser -Name $tempUserName
  }
  $pwPlain = 'McTray!9zQ#' + ([Guid]::NewGuid().ToString('N').Substring(0, 8))
  $secPw = ConvertTo-SecureString -String $pwPlain -AsPlainText -Force
  $null = New-LocalUser -Name $tempUserName -Password $secPw -Description 'Temp non-admin user for Tray verification'
  $createdTempUser = $true
  Add-LocalGroupMember -Group 'Users' -Member $tempUserName -ErrorAction SilentlyContinue

  $unprivResultFile = Join-Path $unprivWork 'unpriv-result.json'
  $unprivErrorFile = Join-Path $unprivWork 'unpriv-error.txt'
  $unprivScriptFile = Join-Path $unprivWork 'run-unpriv-check.ps1'

  $unprivScript = @'
param(
  [string]$TrayExePath,
  [string]$InstallStartupScript,
  [string]$UninstallStartupScript,
  [string]$ResultPath,
  [string]$ErrorPath,
  [string]$ProgramDataLogDir,
  [string]$TempDir,
  [string]$BundleExtractDir
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-UnprivTrayVerify([string]$ExePath, [string]$StepName, [string]$ChildTempDir, [string]$ChildExtractDir) {
  foreach ($dir in @($ChildTempDir, $ChildExtractDir)) {
    if (-not [string]::IsNullOrWhiteSpace($dir) -and -not (Test-Path -LiteralPath $dir -PathType Container)) {
      $null = New-Item -ItemType Directory -Path $dir -Force
    }
  }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $ExePath
  $psi.Arguments = '--verify-startup'
  $psi.WorkingDirectory = Split-Path -Path $ExePath -Parent
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables['TEMP'] = $ChildTempDir
  $psi.EnvironmentVariables['TMP'] = $ChildTempDir
  $psi.EnvironmentVariables['DOTNET_BUNDLE_EXTRACT_BASE_DIR'] = $ChildExtractDir

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    if (-not $proc.Start()) {
      throw "${StepName}: failed to start $ExePath"
    }
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit(20000)) {
      try { $proc.Kill() } catch { }
      throw "${StepName}: timed out after 20s"
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    $exitCode = $proc.ExitCode
  } finally {
    $proc.Dispose()
  }

  if ($exitCode -ne 0) {
    throw "${StepName}: exited with code $exitCode. Stdout: '$stdout' Stderr: '$stderr'"
  }
  $lines = @(([string]$stdout) -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($lines.Count -eq 0) {
    throw "${StepName}: produced empty stdout (exit $exitCode). Stderr: '$stderr'"
  }
  $rawJson = ([string]$lines[$lines.Count - 1]).Trim()
  $parsed = $rawJson | ConvertFrom-Json
  if ($null -eq $parsed) {
    throw "${StepName}: JSON parsed as null ('$rawJson')"
  }
  return [ordered]@{ Raw = $rawJson; Data = $parsed }
}

function Invoke-RawPipeFrame([string]$PipeName, [byte[]]$FrameBytes, [string]$StepName, [bool]$IncludeHeader = $true) {
  $pipe = New-Object System.IO.Pipes.NamedPipeClientStream('.', $PipeName, [System.IO.Pipes.PipeDirection]::InOut, [System.IO.Pipes.PipeOptions]::Asynchronous, [System.Security.Principal.TokenImpersonationLevel]::Identification)
  try {
    $pipe.Connect(2000)
    if ($IncludeHeader) {
      $lenBytes = [BitConverter]::GetBytes([int]$FrameBytes.Length)
      $pipe.Write($lenBytes, 0, 4)
    }
    $pipe.Write($FrameBytes, 0, $FrameBytes.Length)
    $pipe.Flush()

    $hdr = New-Object byte[] 4
    $readHdr = $pipe.Read($hdr, 0, 4)
    if ($readHdr -ne 4) { throw "${StepName}: short response header ($readHdr bytes)" }
    $respLen = [BitConverter]::ToInt32($hdr, 0)
    if ($respLen -le 0 -or $respLen -gt 262144) {
      throw "${StepName}: response length out of bounds ($respLen bytes)"
    }
    $respBuf = New-Object byte[] $respLen
    $off = 0
    while ($off -lt $respLen) {
      $n = $pipe.Read($respBuf, $off, $respLen - $off)
      if ($n -eq 0) { break }
      $off += $n
    }
    if ($off -lt $respLen) {
      throw "${StepName}: truncated response body ($off of $respLen bytes)"
    }
    $jsonText = [System.Text.Encoding]::UTF8.GetString($respBuf, 0, $off)
    $parsed = $jsonText | ConvertFrom-Json
    if ($null -eq $parsed) {
      throw "${StepName}: response JSON parsed as null ('$jsonText')"
    }
    return $parsed
  } finally {
    $pipe.Dispose()
  }
}

try {
  # Verify current process is genuinely NOT an Administrator
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($id)
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Step 4 (role check): standard user verification unexpectedly ran with Administrator role.'
  }

  # A. Run Tray headless startup verification as standard user
  $probeRes = Invoke-UnprivTrayVerify -ExePath $TrayExePath -StepName 'Step 4A (unprivileged Tray --verify-startup)' -ChildTempDir $TempDir -ChildExtractDir $BundleExtractDir
  $probe = $probeRes.Data
  if (-not $probe.verifyStartupOk -or -not $probe.pipeAvailable -or -not $probe.appReady) {
    throw "Step 4A: expected verifyStartupOk=true, pipeAvailable=true, appReady=true; actual: $($probeRes.Raw)"
  }

  # B. Read bounded log file in %ProgramData%\MovieCatalog\logs as standard user
  $logs = @(Get-ChildItem -LiteralPath $ProgramDataLogDir -Filter 'app-*.log' -ErrorAction Stop)
  if ($logs.Count -lt 1) {
    throw "Step 4B: expected >= 1 app-*.log file under '$ProgramDataLogDir', found 0."
  }
  $firstLines = @(Get-Content -LiteralPath $logs[0].FullName -TotalCount 1 -ErrorAction Stop)
  $firstLine = if ($firstLines.Count -gt 0 -and $null -ne $firstLines[0]) { [string]$firstLines[0] } else { '' }
  if ([string]::IsNullOrWhiteSpace($firstLine)) {
    throw "Step 4B: expected non-empty log line in '$($logs[0].FullName)', got empty."
  }

  # C. Exercise live Named Pipe client commands & malformed/oversized rejection from standard user
  $pingResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -StepName 'Step 4C (ping)' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"ping","requestId":"u1"}'))
  if (-not $pingResp.ok -or $null -eq $pingResp.data -or -not $pingResp.data.alive) {
    throw "Step 4C (ping): expected ok=true and data.alive=true, actual: $($pingResp | ConvertTo-Json -Compress)"
  }
  $statusResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -StepName 'Step 4C (get_status)' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"get_status","requestId":"u2"}'))
  if (-not $statusResp.ok -or $null -eq $statusResp.data -or -not $statusResp.data.serviceReady -or $statusResp.data.port -ne 3000) {
    throw "Step 4C (get_status): expected ok=true, serviceReady=true, port=3000; actual: $($statusResp | ConvertTo-Json -Compress)"
  }
  $diagResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -StepName 'Step 4C (get_diagnostics_summary)' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"get_diagnostics_summary","requestId":"u3"}'))
  if (-not $diagResp.ok) {
    throw "Step 4C (get_diagnostics_summary): expected ok=true, actual: $($diagResp | ConvertTo-Json -Compress)"
  }
  $badVerResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -StepName 'Step 4C (bad protocolVersion)' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":99,"command":"ping","requestId":"u4"}'))
  if ($badVerResp.ok -or $badVerResp.code -ne 'UNSUPPORTED_PROTOCOL') {
    throw "Step 4C (bad protocolVersion): expected ok=false, code='UNSUPPORTED_PROTOCOL'; actual: $($badVerResp | ConvertTo-Json -Compress)"
  }
  $badCmdResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -StepName 'Step 4C (unknown command)' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"shell_exec","requestId":"u5"}'))
  if ($badCmdResp.ok -or $badCmdResp.code -ne 'UNKNOWN_COMMAND') {
    throw "Step 4C (unknown command): expected ok=false, code='UNKNOWN_COMMAND'; actual: $($badCmdResp | ConvertTo-Json -Compress)"
  }
  $oversizedHdr = [BitConverter]::GetBytes([int](128 * 1024))
  $oversizedResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -StepName 'Step 4C (oversized frame)' -FrameBytes $oversizedHdr -IncludeHeader $false
  if ($oversizedResp.ok -or $oversizedResp.code -ne 'MESSAGE_TOO_LARGE') {
    throw "Step 4C (oversized frame): expected ok=false, code='MESSAGE_TOO_LARGE'; actual: $($oversizedResp | ConvertTo-Json -Compress)"
  }

  # D. Stop and Restart MovieCatalogService via Windows SCM as standard non-admin user!
  $sc = New-Object System.ServiceProcess.ServiceController('MovieCatalogService')
  try {
    $sc.Refresh()
    if ($sc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Running) {
      throw "Step 4D (SCM stop/start): expected initial Running, actual $($sc.Status)"
    }
    $sc.Stop()
    $sc.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Stopped, [TimeSpan]::FromSeconds(25))

    $sc.Start()
    $sc.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Running, [TimeSpan]::FromSeconds(25))
  } finally {
    $sc.Dispose()
  }

  # E. Verify HKCU startup registration script works unprivileged and cleans up cleanly
  $regTestPath = 'HKCU:\Software\MovieCatalogTestRun'
  $global:LASTEXITCODE = 0
  $regInstLines = @(& $InstallStartupScript -RegistryPath $regTestPath 2>&1)
  if ($LASTEXITCODE -ne 0) {
    throw "Step 4E (install-tray-startup): exited $LASTEXITCODE ($($regInstLines -join ' '))"
  }
  $regInstNonEmpty = @($regInstLines | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
  if ($regInstNonEmpty.Count -eq 0) {
    throw 'Step 4E (install-tray-startup): produced empty output.'
  }
  $regInst = (([string]$regInstNonEmpty[$regInstNonEmpty.Count - 1]).Trim()) | ConvertFrom-Json

  $global:LASTEXITCODE = 0
  $regRemLines = @(& $UninstallStartupScript -RegistryPath $regTestPath 2>&1)
  if ($LASTEXITCODE -ne 0) {
    throw "Step 4E (uninstall-tray-startup): exited $LASTEXITCODE ($($regRemLines -join ' '))"
  }
  $regRemNonEmpty = @($regRemLines | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
  if ($regRemNonEmpty.Count -eq 0) {
    throw 'Step 4E (uninstall-tray-startup): produced empty output.'
  }
  $regRem = (([string]$regRemNonEmpty[$regRemNonEmpty.Count - 1]).Trim()) | ConvertFrom-Json

  Remove-Item -Path $regTestPath -Force -ErrorAction SilentlyContinue
  if ($null -eq $regInst -or -not $regInst.ok -or $null -eq $regRem -or -not $regRem.ok) {
    throw 'Step 4E (HKCU startup): expected ok=true from install and uninstall scripts.'
  }

  $out = [ordered]@{
    ok = $true
    isAdmin = $false
    userName = $id.Name
    pipePingOk = [bool]$pingResp.ok
    pipeStatusPort = [int]$statusResp.data.port
    pipeRejectBadVersion = $badVerResp.code
    pipeRejectUnknownCmd = $badCmdResp.code
    pipeRejectOversized = $oversizedResp.code
    unprivilegedScmStopStartOk = $true
    logCountReadable = $logs.Count
    hkcuStartupTestOk = $true
  }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($ResultPath, ($out | ConvertTo-Json -Depth 4), $utf8NoBom)
} catch {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $errMsg = $_.Exception.Message + "`n" + $_.ScriptStackTrace
  [System.IO.File]::WriteAllText($ErrorPath, $errMsg, $utf8NoBom)
  exit 1
}
'@

  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($unprivScriptFile, ($unprivScript + "`n"), $utf8NoBom)

  $cred = New-Object System.Management.Automation.PSCredential(".\$tempUserName", $secPw)
  $pwshExe = (Get-Process -Id $PID).Path
  $argList = @(
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', $unprivScriptFile,
    '-TrayExePath', $trayExe,
    '-InstallStartupScript', $installTrayStartup,
    '-UninstallStartupScript', $uninstallTrayStartup,
    '-ResultPath', $unprivResultFile,
    '-ErrorPath', $unprivErrorFile,
    '-ProgramDataLogDir', (Join-Path $programDataRoot 'logs'),
    '-TempDir', $unprivTempDir,
    '-BundleExtractDir', $unprivExtractDir
  )
  $proc = Start-Process -FilePath $pwshExe -ArgumentList $argList -Credential $cred -WorkingDirectory $unprivWork -Wait -PassThru -WindowStyle Hidden
  if ($proc.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $unprivResultFile -PathType Leaf)) {
    $detail = if (Test-Path -LiteralPath $unprivErrorFile -PathType Leaf) {
      Get-Content -LiteralPath $unprivErrorFile -Raw -Encoding UTF8
    } else {
      '<no error log written>'
    }
    Fail "Step 4 (unprivileged standard-user suite): exited with code $($proc.ExitCode). Detail:`n$detail"
  }

  $unprivSummary = Get-Content -LiteralPath $unprivResultFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($null -eq $unprivSummary -or -not $unprivSummary.ok -or -not $unprivSummary.unprivilegedScmStopStartOk) {
    Fail "Step 4 (unprivileged standard-user summary): expected ok=true and unprivilegedScmStopStartOk=true; got: $($unprivSummary | ConvertTo-Json -Compress)"
  }

  # 5. Confirm HTTP readiness after standard-user restart and confirm Tray exits never stopped the service
  $null = Wait-HttpReady -Url "http://127.0.0.1:$Port/api/config" -TimeoutSec 25
  $svcAfter = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
  if ($null -eq $svcAfter -or $svcAfter.State -ne 'Running') {
    $actualState = if ($null -eq $svcAfter) { '<missing>' } else { $svcAfter.State }
    Fail "Step 5 (Tray exit non-destructive): expected MovieCatalogService State='Running', actual '$actualState'."
  }

  # 6. Stop and uninstall service cleanly
  $stopOut = Invoke-ServiceJsonScript -ScriptPath $stopScript -ScriptParams @{} -StepName 'Step 6 (stop-service)'
  $uninstallOut = Invoke-ServiceJsonScript -ScriptPath $uninstallScript -ScriptParams @{} -StepName 'Step 6 (uninstall-service)'
  if (-not $stopOut.ok -or -not $uninstallOut.ok) {
    Fail "Step 6 (cleanup): expected ok=true from stop/uninstall; stop=$($stopOut | ConvertTo-Json -Compress), uninstall=$($uninstallOut | ConvertTo-Json -Compress)"
  }

  $summary = [ordered]@{
    trayIntegrationPassed = $true
    narrowScmSddlVerified = $true
    unrelatedServiceSddlUntouched = $true
    trayVerifyStoppedOk = $true
    trayVerifyRunningAndPipeOk = $true
    standardUser = $unprivSummary
  }
  Write-Output ($summary | ConvertTo-Json -Depth 5)
} finally {
  $leftover = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
  if ($null -ne $leftover -and (Test-Path -LiteralPath $uninstallScript)) {
    try { & $uninstallScript | Out-Null } catch { }
  }
  if ($createdTempUser) {
    try { Remove-LocalUser -Name $tempUserName -ErrorAction SilentlyContinue } catch { }
  }
  foreach ($dir in @($verifyRoot, $unprivWork)) {
    if (Test-Path -LiteralPath $dir) {
      Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  if (-not $programDataPreExisted -and (Test-Path -LiteralPath $programDataRoot)) {
    Remove-Item -LiteralPath $programDataRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
