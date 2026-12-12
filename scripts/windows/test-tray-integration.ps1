[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [int]$Port = 3000,
  [string]$ExpectedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
  Write-Error $Message
  exit 1
}

function Wait-HttpReady([string]$Url, [int]$TimeoutSec = 25) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -eq 200) {
        return $resp
      }
    } catch {
      Start-Sleep -Milliseconds 300
    }
  }
  Fail "Timed out waiting for HTTP 200 at $Url"
}

if ([string]::IsNullOrWhiteSpace($PackageDir)) {
  $PackageDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'MovieCatalog-Stage', 'MovieCatalog-Windows-x64')
}
$PackageDir = (Resolve-Path -LiteralPath $PackageDir).Path

$existingSvc = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
if ($null -ne $existingSvc) {
  Fail "MovieCatalogService already exists on this runner ($($existingSvc.PathName)). Refusing to run destructive Tray integration verification."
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
  $baselineEventLogSddl = ((@(& sc.exe sdshow EventLog 2>&1) | ForEach-Object { [string]$_ }) -join '').Trim()

  # 1. Install MovieCatalogService (stopped) and verify narrow SCM SDDL
  $installOut = (& $installScript -ExpectedWinSwSha256 $ExpectedWinSwSha256 | ConvertFrom-Json)
  if (-not $installOut.ok -or $installOut.pipeName -ne 'MovieCatalogServicePipe') {
    Fail "Unexpected install-service.ps1 output: $($installOut | ConvertTo-Json -Compress)"
  }

  $mcSddl = ((@(& sc.exe sdshow MovieCatalogService 2>&1) | ForEach-Object { [string]$_ }) -join '').Trim()
  if ($mcSddl.IndexOf('(A;;CCLCSWRPWPLOCRRC;;;BU)', [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Fail "MovieCatalogService SDDL missing narrow BUILTIN\Users control ACE. Actual: $mcSddl"
  }
  $buDaclMatches = [regex]::Matches($mcSddl, '\(A;;([^;]+);;;BU\)')
  foreach ($m in $buDaclMatches) {
    $rights = $m.Groups[1].Value
    if ($rights -match 'DC|WD|WO|SD|GA') {
      Fail "MovieCatalogService BUILTIN\Users ACE grants excessive rights ($rights) in SDDL: $mcSddl"
    }
  }
  $afterEventLogSddl = ((@(& sc.exe sdshow EventLog 2>&1) | ForEach-Object { [string]$_ }) -join '').Trim()
  if ($afterEventLogSddl -ne $baselineEventLogSddl) {
    Fail "Unrelated EventLog service SDDL changed unexpectedly."
  }

  # 2. Verify Tray startup probe while service is Stopped
  $stoppedProbeRaw = ((@(& $trayExe '--verify-startup' 2>&1) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) | Select-Object -Last 1).Trim()
  $stoppedProbe = $stoppedProbeRaw | ConvertFrom-Json
  if (-not $stoppedProbe.verifyStartupOk -or $stoppedProbe.scmState -ne 'Stopped' -or $stoppedProbe.appReady) {
    Fail "Expected Stopped/not-ready Tray probe, got: $stoppedProbeRaw"
  }

  # 3. Start service and verify Tray probe reports Running + Ready + PipeAvailable
  $startOut = (& $startScript -ExpectedWinSwSha256 $ExpectedWinSwSha256 | ConvertFrom-Json)
  if (-not $startOut.ok -or $startOut.state -ne 'Running') {
    Fail "Service failed to start for Tray verification."
  }
  $null = Wait-HttpReady -Url "http://127.0.0.1:$Port/api/config" -TimeoutSec 25

  $runningProbeRaw = ((@(& $trayExe '--verify-startup' 2>&1) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) | Select-Object -Last 1).Trim()
  $runningProbe = $runningProbeRaw | ConvertFrom-Json
  if (-not $runningProbe.verifyStartupOk -or $runningProbe.scmState -ne 'Running' -or -not $runningProbe.appReady -or -not $runningProbe.pipeAvailable) {
    Fail "Expected Running+AppReady+PipeAvailable Tray probe, got: $runningProbeRaw"
  }

  # 4. Create temporary standard (non-admin) Windows local user and test unprivileged access end-to-end
  $null = & icacls $unprivWork /grant '*S-1-5-32-545:(OI)(CI)(M)' /T /C 2>&1
  if ($LASTEXITCODE -ne 0) {
    Fail "Failed to grant BUILTIN\Users modify on $unprivWork"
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
  $unprivScriptFile = Join-Path $unprivWork 'run-unpriv-check.ps1'

  $unprivScript = @'
param(
  [string]$TrayExePath,
  [string]$InstallStartupScript,
  [string]$UninstallStartupScript,
  [string]$ResultPath,
  [string]$ProgramDataLogDir
)
$ErrorActionPreference = 'Stop'

# Verify current process is genuinely NOT an Administrator
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($id)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Standard user verification unexpectedly ran with Administrator role.'
}

# A. Run Tray headless startup verification as standard user
$probeLine = ((@(& $TrayExePath '--verify-startup' 2>&1) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) | Select-Object -Last 1).Trim()
$probe = $probeLine | ConvertFrom-Json
if (-not $probe.verifyStartupOk -or -not $probe.pipeAvailable -or -not $probe.appReady) {
  throw "Unprivileged Tray startup probe failed: $probeLine"
}

# B. Read bounded log file in %ProgramData%\MovieCatalog\logs as standard user
$logs = @(Get-ChildItem -LiteralPath $ProgramDataLogDir -Filter 'app-*.log' -ErrorAction Stop)
if ($logs.Count -lt 1) {
  throw "Standard user could not list app logs under $ProgramDataLogDir"
}
$firstLine = (Get-Content -LiteralPath $logs[0].FullName -TotalCount 1)
if ([string]::IsNullOrWhiteSpace($firstLine)) {
  throw 'Standard user could not read log file content.'
}

# C. Exercise live Named Pipe client commands & malformed/oversized rejection from standard user
function Invoke-RawPipeFrame([string]$PipeName, [byte[]]$FrameBytes, [bool]$IncludeHeader = $true) {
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
    if ($readHdr -ne 4) { throw 'Short response header from pipe.' }
    $respLen = [BitConverter]::ToInt32($hdr, 0)
    $respBuf = New-Object byte[] $respLen
    $off = 0
    while ($off -lt $respLen) {
      $n = $pipe.Read($respBuf, $off, $respLen - $off)
      if ($n -eq 0) { break }
      $off += $n
    }
    return ([System.Text.Encoding]::UTF8.GetString($respBuf, 0, $off) | ConvertFrom-Json)
  } finally {
    $pipe.Dispose()
  }
}

$pingResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"ping","requestId":"u1"}'))
if (-not $pingResp.ok -or -not $pingResp.data.alive) {
  throw 'Unprivileged pipe ping failed.'
}
$statusResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"get_status","requestId":"u2"}'))
if (-not $statusResp.ok -or -not $statusResp.data.serviceReady -or $statusResp.data.port -ne 3000) {
  throw 'Unprivileged pipe get_status failed.'
}
$diagResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"get_diagnostics_summary","requestId":"u3"}'))
if (-not $diagResp.ok) {
  throw 'Unprivileged pipe get_diagnostics_summary failed.'
}
$badVerResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":99,"command":"ping","requestId":"u4"}'))
if ($badVerResp.ok -or $badVerResp.code -ne 'UNSUPPORTED_PROTOCOL') {
  throw 'Pipe failed to reject unsupported protocolVersion.'
}
$badCmdResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -FrameBytes ([System.Text.Encoding]::UTF8.GetBytes('{"protocolVersion":1,"command":"shell_exec","requestId":"u5"}'))
if ($badCmdResp.ok -or $badCmdResp.code -ne 'UNKNOWN_COMMAND') {
  throw 'Pipe failed to reject non-allow-listed command.'
}
$oversizedHdr = [BitConverter]::GetBytes([int](128 * 1024))
$oversizedResp = Invoke-RawPipeFrame -PipeName 'MovieCatalogServicePipe' -FrameBytes $oversizedHdr -IncludeHeader $false
if ($oversizedResp.ok -or $oversizedResp.code -ne 'MESSAGE_TOO_LARGE') {
  throw 'Pipe failed to reject oversized length header.'
}

# D. Stop and Restart MovieCatalogService via Windows SCM as standard non-admin user!
$sc = New-Object System.ServiceProcess.ServiceController('MovieCatalogService')
try {
  $sc.Refresh()
  if ($sc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Running) {
    throw "Expected Running before standard user stop, got $($sc.Status)"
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
$regInst = (& $InstallStartupScript -RegistryPath $regTestPath | ConvertFrom-Json)
$regRem = (& $UninstallStartupScript -RegistryPath $regTestPath | ConvertFrom-Json)
Remove-Item -Path $regTestPath -Force -ErrorAction SilentlyContinue
if (-not $regInst.ok -or -not $regRem.ok) {
  throw 'HKCU startup install/uninstall test failed.'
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
    '-ProgramDataLogDir', (Join-Path $programDataRoot 'logs')
  )
  $proc = Start-Process -FilePath $pwshExe -ArgumentList $argList -Credential $cred -WorkingDirectory $unprivWork -Wait -PassThru -WindowStyle Hidden
  if ($proc.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $unprivResultFile -PathType Leaf)) {
    Fail "Standard non-admin user verification process exited with code $($proc.ExitCode)."
  }

  $unprivSummary = Get-Content -LiteralPath $unprivResultFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $unprivSummary.ok -or -not $unprivSummary.unprivilegedScmStopStartOk) {
    Fail "Unexpected unprivileged test summary: $($unprivSummary | ConvertTo-Json -Compress)"
  }

  # 5. Confirm HTTP readiness after standard-user restart and confirm Tray exits never stopped the service
  $null = Wait-HttpReady -Url "http://127.0.0.1:$Port/api/config" -TimeoutSec 25
  $svcAfter = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
  if ($null -eq $svcAfter -or $svcAfter.State -ne 'Running') {
    Fail 'MovieCatalogService was expected to remain Running after Tray verification exit.'
  }

  # 6. Stop and uninstall service cleanly
  $stopOut = (& $stopScript | ConvertFrom-Json)
  $uninstallOut = (& $uninstallScript | ConvertFrom-Json)
  if (-not $stopOut.ok -or -not $uninstallOut.ok) {
    Fail 'Failed to stop or uninstall service cleanly at end of Tray verification.'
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
