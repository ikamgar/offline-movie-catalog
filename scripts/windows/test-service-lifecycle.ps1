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

function Test-PortInUse([int]$TestPort) {
  foreach ($hostAddr in @('127.0.0.1', '::1')) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
      $iar = $client.BeginConnect($hostAddr, $TestPort, $null, $null)
      $connected = $iar.AsyncWaitHandle.WaitOne(250, $false)
      if ($connected -and $client.Connected) {
        $client.EndConnect($iar)
        return $true
      }
    } catch { } finally {
      $client.Dispose()
    }
  }
  return $false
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

if (Test-PortInUse -TestPort $Port) {
  Fail "Port $Port is already in use before starting Windows service lifecycle verification."
}

$existingSvc = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
if ($null -ne $existingSvc) {
  Fail "MovieCatalogService already exists on this runner ($($existingSvc.PathName)). Refusing to run destructive lifecycle verification."
}

# Stage a clean copy outside user profile directories so NT AUTHORITY\LocalService can execute it
$verifyRoot = Join-Path $env:SystemDrive 'MovieCatalog-ServiceVerify'
$programDataRoot = Join-Path $env:ProgramData 'MovieCatalog'
$programDataPreExisted = Test-Path -LiteralPath $programDataRoot

if (Test-Path -LiteralPath $verifyRoot) {
  Remove-Item -LiteralPath $verifyRoot -Recurse -Force
}
Copy-Item -LiteralPath $PackageDir -Destination $verifyRoot -Recurse -Force

$serviceDir = Join-Path $verifyRoot 'service'
$runtimeNode = Join-Path $verifyRoot 'runtime\node.exe'
$appDir = Join-Path $verifyRoot 'app'

$installScript = Join-Path $serviceDir 'install-service.ps1'
$startScript = Join-Path $serviceDir 'start-service.ps1'
$stopScript = Join-Path $serviceDir 'stop-service.ps1'
$statusScript = Join-Path $serviceDir 'status-service.ps1'
$uninstallScript = Join-Path $serviceDir 'uninstall-service.ps1'

$prevNoPause = $env:MOVIECATALOG_NO_PAUSE
$env:MOVIECATALOG_NO_PAUSE = '1'

try {
  # 1. Install service (twice to prove idempotency)
  $install1 = (& $installScript -ExpectedWinSwSha256 $ExpectedWinSwSha256 | ConvertFrom-Json)
  if (-not $install1.ok -or $install1.action -ne 'installed') {
    Fail "Unexpected install-service.ps1 first run result: $($install1 | ConvertTo-Json -Compress)"
  }
  $install2 = (& $installScript -ExpectedWinSwSha256 $ExpectedWinSwSha256 | ConvertFrom-Json)
  if (-not $install2.ok -or $install2.action -ne 'already-installed') {
    Fail "Unexpected install-service.ps1 second run result: $($install2 | ConvertTo-Json -Compress)"
  }

  $statusStopped = (& $statusScript | ConvertFrom-Json)
  if (-not $statusStopped.installed -or $statusStopped.state -ne 'Stopped') {
    Fail "Expected installed Stopped state, got: $($statusStopped | ConvertTo-Json -Compress)"
  }
  if ($statusStopped.account -notmatch 'LocalService') {
    Fail "Expected LocalService account, got '$($statusStopped.account)'"
  }
  if ($statusStopped.startMode -ne 'Auto') {
    Fail "Expected Automatic start mode, got '$($statusStopped.startMode)'"
  }

  # Seed sentinel data file to verify uninstall preserves user data
  $sentinelFile = Join-Path $programDataRoot 'data\ci-preserve-check.txt'
  [System.IO.File]::WriteAllText($sentinelFile, 'keep-me-across-uninstall')

  # 2. Start service (twice to prove idempotency)
  $start1 = (& $startScript -ExpectedWinSwSha256 $ExpectedWinSwSha256 | ConvertFrom-Json)
  if (-not $start1.ok -or $start1.state -ne 'Running' -or $start1.nodeProcessIds.Count -lt 1) {
    Fail "Unexpected start-service.ps1 first run result: $($start1 | ConvertTo-Json -Compress)"
  }
  $initialNodePid = [int]$start1.nodeProcessIds[0]

  $start2 = (& $startScript -ExpectedWinSwSha256 $ExpectedWinSwSha256 | ConvertFrom-Json)
  if (-not $start2.ok -or $start2.action -ne 'already-running') {
    Fail "Unexpected start-service.ps1 second run result: $($start2 | ConvertTo-Json -Compress)"
  }

  # 3. Verify HTTP + WebSocket readiness under LocalService
  $baseUrl = "http://127.0.0.1:$Port"
  $cfgResp = Wait-HttpReady -Url "$baseUrl/api/config" -TimeoutSec 25
  $cfgData = $cfgResp.Content | ConvertFrom-Json
  $moviesResp = Wait-HttpReady -Url "$baseUrl/api/movies" -TimeoutSec 10
  if ($moviesResp.StatusCode -ne 200) {
    Fail "Expected HTTP 200 from /api/movies"
  }

  $wsProbeScript = @"
const path = require('path');
const WebSocket = require(path.join(process.cwd(), 'node_modules', 'ws'));
const ws = new WebSocket('ws://127.0.0.1:$Port');
const timer = setTimeout(() => { console.error('WS timeout'); process.exit(1); }, 5000);
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', payload: { role: 'customer' } })));
ws.on('message', (raw) => {
  const msg = JSON.parse(String(raw));
  if (!msg || msg.type !== 'hello:ack' || !msg.payload || msg.payload.protocol !== 3) {
    process.exit(1);
  }
  clearTimeout(timer);
  console.log(JSON.stringify({ wsOk: true, protocol: msg.payload.protocol }));
  ws.close();
  process.exit(0);
});
ws.on('error', () => process.exit(1));
"@
  $wsProbeFile = Join-Path $verifyRoot 'ws-service-probe.cjs'
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($wsProbeFile, ($wsProbeScript + "`n"), $utf8NoBom)
  Push-Location $appDir
  try {
    $null = & $runtimeNode $wsProbeFile
    if ($LASTEXITCODE -ne 0) {
      Fail "WebSocket handshake probe failed against running Windows Service."
    }
  } finally {
    Pop-Location
    Remove-Item -LiteralPath $wsProbeFile -Force -ErrorAction SilentlyContinue
  }

  # 4. Verify Start.bat and Stop.bat refuse duplicate/conflicting actions while service is running
  Push-Location $appDir
  try {
    $startBatOut = (& cmd.exe /c Start.bat 2>&1) -join "`n"
    if ($LASTEXITCODE -eq 0) {
      Fail "Start.bat unexpectedly exited 0 while MovieCatalogService was running:`n$startBatOut"
    }
    if ($startBatOut -notmatch 'MovieCatalogService') {
      Fail "Start.bat duplicate guard output missing service explanation:`n$startBatOut"
    }

    $stopBatOut = (& cmd.exe /c Stop.bat 2>&1) -join "`n"
    if ($LASTEXITCODE -eq 0) {
      Fail "Stop.bat unexpectedly exited 0 while MovieCatalogService was running:`n$stopBatOut"
    }
    if (Test-Path -LiteralPath (Join-Path $appDir 'logs\stop.request')) {
      Fail "Stop.bat wrote logs\stop.request even though MovieCatalogService was running."
    }
  } finally {
    Pop-Location
  }

  # 5. Simulate unexpected node.exe crash and verify WinSW/SCM bounded restart recovers HTTP readiness
  Stop-Process -Id $initialNodePid -Force
  $recoveredPid = 0
  $recoverDeadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $recoverDeadline) {
    $st = (& $statusScript | ConvertFrom-Json)
    if ($st.state -eq 'Running' -and $st.nodeProcessIds.Count -ge 1) {
      $candPid = [int]$st.nodeProcessIds[0]
      if ($candPid -ne $initialNodePid) {
        $recoveredPid = $candPid
        break
      }
    }
    Start-Sleep -Milliseconds 300
  }
  if ($recoveredPid -eq 0) {
    Fail "WinSW/SCM did not restart node.exe after simulated crash of PID $initialNodePid."
  }
  $null = Wait-HttpReady -Url "$baseUrl/api/config" -TimeoutSec 20

  # 6. Stop service gracefully (twice for idempotency) and check logs + zero orphan processes
  $stop1 = (& $stopScript | ConvertFrom-Json)
  if (-not $stop1.ok -or $stop1.state -ne 'Stopped' -or $stop1.remainingNodeProcesses -ne 0) {
    Fail "Unexpected stop-service.ps1 first run result: $($stop1 | ConvertTo-Json -Compress)"
  }
  $stop2 = (& $stopScript | ConvertFrom-Json)
  if (-not $stop2.ok -or $stop2.action -ne 'already-stopped') {
    Fail "Unexpected stop-service.ps1 second run result: $($stop2 | ConvertTo-Json -Compress)"
  }

  $appLogs = @(Get-ChildItem -LiteralPath (Join-Path $programDataRoot 'logs') -Filter 'app-*.log' -ErrorAction SilentlyContinue)
  if ($appLogs.Count -lt 1) {
    Fail "Expected app-YYYYMMDD.log in $($programDataRoot)\logs"
  }
  $combinedLog = ($appLogs | ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw }) -join "`n"
  if ($combinedLog -notmatch 'stop request received' -or $combinedLog -notmatch 'shutdown complete') {
    Fail "App log missing expected graceful shutdown markers:`n$combinedLog"
  }

  $winswLogs = @(Get-ChildItem -LiteralPath (Join-Path $programDataRoot 'logs') -Filter 'MovieCatalogService*' -ErrorAction SilentlyContinue)
  if ($winswLogs.Count -lt 1) {
    Fail "Expected WinSW log files in $($programDataRoot)\logs"
  }

  # 7. Uninstall service (twice for idempotency) and verify user data + logs remain preserved
  $uninst1 = (& $uninstallScript | ConvertFrom-Json)
  if (-not $uninst1.ok -or $uninst1.action -ne 'uninstalled') {
    Fail "Unexpected uninstall-service.ps1 first run result: $($uninst1 | ConvertTo-Json -Compress)"
  }
  $uninst2 = (& $uninstallScript | ConvertFrom-Json)
  if (-not $uninst2.ok -or $uninst2.action -ne 'already-uninstalled') {
    Fail "Unexpected uninstall-service.ps1 second run result: $($uninst2 | ConvertTo-Json -Compress)"
  }

  if (-not (Test-Path -LiteralPath $sentinelFile -PathType Leaf)) {
    Fail "Uninstall deleted sentinel user data file: $sentinelFile"
  }
  if ((Get-ChildItem -LiteralPath (Join-Path $programDataRoot 'logs')).Count -lt 1) {
    Fail "Uninstall deleted logs under $($programDataRoot)\logs"
  }

  $summary = [ordered]@{
    serviceLifecyclePassed = $true
    version = $cfgData.version
    port = $Port
    initialNodePid = $initialNodePid
    recoveredNodePid = $recoveredPid
    appLogCount = $appLogs.Count
    winswLogCount = $winswLogs.Count
    dataPreservedAfterUninstall = $true
  }
  Write-Output ($summary | ConvertTo-Json -Depth 4)
} finally {
  if ($null -ne $prevNoPause) {
    $env:MOVIECATALOG_NO_PAUSE = $prevNoPause
  } else {
    Remove-Item Env:MOVIECATALOG_NO_PAUSE -ErrorAction SilentlyContinue
  }

  # Best-effort cleanup if any step failed mid-way
  $leftover = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
  if ($null -ne $leftover -and (Test-Path -LiteralPath $uninstallScript)) {
    try { & $uninstallScript | Out-Null } catch { }
  }
  if (Test-Path -LiteralPath $verifyRoot) {
    Remove-Item -LiteralPath $verifyRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (-not $programDataPreExisted -and (Test-Path -LiteralPath $programDataRoot)) {
    Remove-Item -LiteralPath $programDataRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
