[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [int]$StartupTimeoutSec = 25,
  [int]$ShutdownTimeoutSec = 10
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
  Write-Error $Message
  exit 1
}

function Test-PortInUse([int]$Port) {
  foreach ($hostAddr in @('127.0.0.1', '::1')) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
      $iar = $client.BeginConnect($hostAddr, $Port, $null, $null)
      $connected = $iar.AsyncWaitHandle.WaitOne(250, $false)
      if ($connected -and $client.Connected) {
        $client.EndConnect($iar)
        return $true
      }
    } catch {
      # Not listening on this loopback address
    } finally {
      $client.Dispose()
    }
  }
  return $false
}

if ([string]::IsNullOrWhiteSpace($PackageDir)) {
  $PackageDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'MovieCatalog-Stage', 'MovieCatalog-Windows-x64')
}
if (-not (Test-Path -LiteralPath $PackageDir -PathType Container)) {
  Fail "Package directory does not exist: $PackageDir"
}
$PackageDir = (Resolve-Path -LiteralPath $PackageDir).Path

$RuntimeNode = Join-Path $PackageDir 'runtime\node.exe'
$AppDir = Join-Path $PackageDir 'app'
if (-not (Test-Path -LiteralPath $RuntimeNode -PathType Leaf)) {
  Fail "Bundled node.exe not found: $RuntimeNode"
}
if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'server.js') -PathType Leaf)) {
  Fail "Server entry point not found: $(Join-Path $AppDir 'server.js')"
}

# Resolve configured port using bundled node.exe without overriding or choosing a random port
Push-Location $AppDir
try {
  $portText = (& $RuntimeNode 'scripts\print-urls.js' '--port-only').Trim()
  if ($LASTEXITCODE -ne 0) {
    Fail 'Failed to resolve configured port via scripts\print-urls.js --port-only'
  }
} finally {
  Pop-Location
}

$Port = 0
if (-not [int]::TryParse($portText, [ref]$Port) -or $Port -lt 1 -or $Port -gt 65535) {
  Fail "Invalid resolved port: '$portText'"
}

# Fail clearly if the configured port is already occupied (never pick a random port)
if (Test-PortInUse -Port $Port) {
  Fail "Configured port $Port is already in use before starting the smoke test. Free port $Port and retry."
}

# Isolate smoke-test Library and Data directories in TEMP so real user data is never touched
$smokeRunRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("mc-smoke-" + [System.Guid]::NewGuid().ToString('N'))
$smokeLib = Join-Path $smokeRunRoot 'Library'
$smokeData = Join-Path $smokeRunRoot 'data'
$stdoutLog = Join-Path $smokeRunRoot 'stdout.log'
$stderrLog = Join-Path $smokeRunRoot 'stderr.log'
$null = New-Item -ItemType Directory -Path (Join-Path $smokeLib 'Movies\Action') -Force
$null = New-Item -ItemType Directory -Path $smokeData -Force

$logsDirInApp = Join-Path $AppDir 'logs'
$logsExistedBefore = Test-Path -LiteralPath $logsDirInApp

$prevLibraryEnv = $env:LIBRARY_PATH
$prevDataEnv = $env:DATA_DIR
$proc = $null

try {
  $env:LIBRARY_PATH = $smokeLib
  $env:DATA_DIR = $smokeData

  # Start real supervisor + server using bundled node.exe and staged app working directory
  $proc = Start-Process -FilePath $RuntimeNode `
    -ArgumentList @('scripts\supervisor.js') `
    -WorkingDirectory $AppDir `
    -RedirectStandardOutput $stdoutLog `
    -RedirectStandardError $stderrLog `
    -NoNewWindow `
    -PassThru

  $baseUrl = "http://127.0.0.1:$Port"
  $deadline = (Get-Date).AddSeconds($StartupTimeoutSec)
  $ready = $false
  $configData = $null

  while ((Get-Date) -lt $deadline) {
    if ($proc.HasExited) {
      $errText = if (Test-Path -LiteralPath $stderrLog) { Get-Content -LiteralPath $stderrLog -Raw } else { '' }
      $outText = if (Test-Path -LiteralPath $stdoutLog) { Get-Content -LiteralPath $stdoutLog -Raw } else { '' }
      Fail "Packaged server exited prematurely (exit code $($proc.ExitCode)).`nSTDOUT:`n$outText`nSTDERR:`n$errText"
    }
    try {
      $resp = Invoke-WebRequest -Uri "$baseUrl/api/config" -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -eq 200) {
        $configData = $resp.Content | ConvertFrom-Json
        $ready = $true
        break
      }
    } catch {
      Start-Sleep -Milliseconds 250
    }
  }

  if (-not $ready) {
    $errText = if (Test-Path -LiteralPath $stderrLog) { Get-Content -LiteralPath $stderrLog -Raw } else { '' }
    $outText = if (Test-Path -LiteralPath $stdoutLog) { Get-Content -LiteralPath $stdoutLog -Raw } else { '' }
    Fail "Timed out after ${StartupTimeoutSec}s waiting for $baseUrl/api/config.`nSTDOUT:`n$outText`nSTDERR:`n$errText"
  }

  $pkgVersion = (Get-Content -LiteralPath (Join-Path $AppDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
  if ($configData.version -ne $pkgVersion) {
    Fail "Version mismatch in /api/config: expected '$pkgVersion', got '$($configData.version)'"
  }

  # Verify root HTML, API movies, font asset, and print stylesheet
  $htmlResp = Invoke-WebRequest -Uri "$baseUrl/" -UseBasicParsing -TimeoutSec 5
  if ($htmlResp.StatusCode -ne 200 -or $htmlResp.Content -notmatch '<app-root>') {
    Fail "Unexpected root HTML response from $baseUrl/ (status $($htmlResp.StatusCode))"
  }

  $moviesResp = Invoke-WebRequest -Uri "$baseUrl/api/movies" -UseBasicParsing -TimeoutSec 5
  $moviesJson = $moviesResp.Content | ConvertFrom-Json
  if ($moviesResp.StatusCode -ne 200 -or $null -eq $moviesJson.movies) {
    Fail "Unexpected /api/movies response from $baseUrl/api/movies"
  }

  $fontResp = Invoke-WebRequest -Uri "$baseUrl/assets/fonts/Vazirmatn-Variable.woff2" -UseBasicParsing -TimeoutSec 5
  if ($fontResp.StatusCode -ne 200 -or $fontResp.RawContentLength -le 0) {
    Fail "Font asset verification failed for /assets/fonts/Vazirmatn-Variable.woff2"
  }

  $printCssResp = Invoke-WebRequest -Uri "$baseUrl/css/print.css" -UseBasicParsing -TimeoutSec 5
  if ($printCssResp.StatusCode -ne 200) {
    Fail "Print stylesheet verification failed for /css/print.css"
  }

  # Verify WebSocket endpoint using bundled node.exe + staged ws module
  $wsProbeScript = @"
const path = require('path');
const WebSocket = require(path.join(process.cwd(), 'node_modules', 'ws'));
const ws = new WebSocket('ws://127.0.0.1:$Port');
const timer = setTimeout(() => {
  console.error('WebSocket smoke check timed out');
  process.exit(1);
}, 5000);
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', payload: { role: 'customer' } }));
});
ws.on('message', (raw) => {
  const msg = JSON.parse(String(raw));
  if (!msg || msg.type !== 'hello:ack' || !msg.payload || msg.payload.role !== 'customer' || msg.payload.protocol !== 3) {
    console.error('Unexpected WebSocket handshake response:', String(raw));
    process.exit(1);
  }
  clearTimeout(timer);
  console.log(JSON.stringify({ wsOk: true, firstMessageType: msg.type, protocol: msg.payload.protocol }));
  ws.close();
  process.exit(0);
});
ws.on('error', (err) => {
  clearTimeout(timer);
  console.error('WebSocket error:', err.message);
  process.exit(1);
});
"@
  $wsProbeFile = Join-Path $smokeRunRoot 'ws-smoke-probe.cjs'
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($wsProbeFile, ($wsProbeScript + "`n"), $utf8NoBom)

  Push-Location $AppDir
  try {
    $wsLines = @(& $RuntimeNode $wsProbeFile)
    if ($LASTEXITCODE -ne 0) {
      Fail "WebSocket smoke test failed against ws://127.0.0.1:$Port"
    }
    $wsOut = (($wsLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) | Select-Object -Last 1).Trim()
  } finally {
    Pop-Location
  }
  $wsResult = $wsOut | ConvertFrom-Json

  # Trigger graceful stop using the exact Stop.bat mechanism (logs/stop.request)
  if (-not (Test-Path -LiteralPath $logsDirInApp)) {
    $null = New-Item -ItemType Directory -Path $logsDirInApp -Force
  }
  [System.IO.File]::WriteAllText((Join-Path $logsDirInApp 'stop.request'), "stop`r`n")

  if (-not $proc.WaitForExit($ShutdownTimeoutSec * 1000)) {
    Fail "Packaged supervisor/server did not shut down cleanly within ${ShutdownTimeoutSec}s after stop.request"
  }
  if ($proc.ExitCode -ne 0) {
    Fail "Packaged supervisor exited with non-zero code $($proc.ExitCode) after stop.request"
  }

  $smokeSummary = [ordered]@{
    smokeTestPassed = $true
    port = $Port
    version = $configData.version
    htmlStatus = $htmlResp.StatusCode
    moviesStatus = $moviesResp.StatusCode
    fontBytes = $fontResp.RawContentLength
    wsOk = [bool]$wsResult.wsOk
    wsFirstMessageType = $wsResult.firstMessageType
    gracefulExitCode = $proc.ExitCode
  }
  Write-Output ($smokeSummary | ConvertTo-Json -Depth 4)
} finally {
  if ($null -ne $proc -and -not $proc.HasExited) {
    try {
      & taskkill /PID $proc.Id /T /F 2>$null | Out-Null
    } catch { }
    try { $proc.WaitForExit(3000) | Out-Null } catch { }
  }

  $env:LIBRARY_PATH = $prevLibraryEnv
  $env:DATA_DIR = $prevDataEnv

  if (-not $logsExistedBefore -and (Test-Path -LiteralPath $logsDirInApp)) {
    Remove-Item -LiteralPath $logsDirInApp -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $smokeRunRoot) {
    Remove-Item -LiteralPath $smokeRunRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
