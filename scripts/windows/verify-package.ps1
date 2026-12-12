[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [string]$ExpectedNodeVersion = '22.23.5',
  [string]$ExpectedNodeSha256 = '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a',
  [string]$ExpectedWinSwVersion = '2.14.2',
  [string]$ExpectedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448',
  [switch]$RequireSharp
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
  Write-Error $Message
  exit 1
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
$ServiceDir = Join-Path $PackageDir 'service'
$TrayDir = Join-Path $PackageDir 'tray'
$TrayExe = Join-Path $TrayDir 'MovieCatalog.Tray.exe'
$PipeHostExe = Join-Path $AppDir 'native\MovieCatalog.PipeHost.exe'
$ServiceExe = Join-Path $ServiceDir 'MovieCatalogService.exe'
$ServiceXml = Join-Path $ServiceDir 'MovieCatalogService.xml'
$ServiceLicense = Join-Path $ServiceDir 'WinSW-LICENSE.txt'
$ManifestPath = Join-Path $PackageDir 'manifest.json'
$ReadmePath = Join-Path $PackageDir 'README-Windows.txt'

# 1. Verify top-level files and directories
foreach ($reqFile in @($RuntimeNode, $ManifestPath, $ReadmePath, $ServiceExe, $ServiceXml, $ServiceLicense, $TrayExe, $PipeHostExe)) {
  if (-not (Test-Path -LiteralPath $reqFile -PathType Leaf)) {
    Fail "Missing required package file: $reqFile"
  }
}
foreach ($reqDir in @($AppDir, $ServiceDir, $TrayDir)) {
  if (-not (Test-Path -LiteralPath $reqDir -PathType Container)) {
    Fail "Missing required package directory: $reqDir"
  }
}

foreach ($trayScript in @('install-tray-startup.ps1', 'uninstall-tray-startup.ps1')) {
  $trayScriptPath = Join-Path $TrayDir $trayScript
  if (-not (Test-Path -LiteralPath $trayScriptPath -PathType Leaf)) {
    Fail "Missing required tray startup script: $trayScriptPath"
  }
}

foreach ($svcScript in @(
  'service-common.ps1',
  'install-service.ps1',
  'start-service.ps1',
  'stop-service.ps1',
  'status-service.ps1',
  'uninstall-service.ps1',
  'manage-firewall.ps1',
  'installer-actions.ps1'
)) {
  $svcScriptPath = Join-Path $ServiceDir $svcScript
  if (-not (Test-Path -LiteralPath $svcScriptPath -PathType Leaf)) {
    Fail "Missing required service script: $svcScriptPath"
  }
}

function Get-Sha256Lower([string]$FilePath, [string]$Label) {
  $hashObj = Get-FileHash -LiteralPath $FilePath -Algorithm SHA256 -ErrorAction SilentlyContinue
  if ($null -eq $hashObj -or [string]::IsNullOrWhiteSpace([string]$hashObj.Hash)) {
    Fail "Failed to compute SHA-256 hash for $Label ($FilePath)."
  }
  return ([string]$hashObj.Hash).Trim().ToLowerInvariant()
}

# 2. Verify manifest.json parses cleanly
try {
  $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
} catch {
  Fail "Failed to parse manifest.json at $ManifestPath : $_"
}
if ($null -eq $manifest) {
  Fail "manifest.json parsed as null at $ManifestPath"
}
if ($manifest.architecture -ne 'x64' -or $manifest.targetPlatform -ne 'win32') {
  Fail "Invalid manifest platform metadata: $($manifest.targetPlatform)/$($manifest.architecture)"
}
if ($null -eq $manifest.winsw -or $manifest.winsw.version -ne "v$ExpectedWinSwVersion") {
  Fail "Invalid manifest WinSW metadata (expected v$ExpectedWinSwVersion)."
}
if ($null -eq $manifest.pipeHost -or [string]::IsNullOrWhiteSpace([string]$manifest.pipeHost.exeSha256)) {
  Fail 'Invalid manifest pipeHost metadata (missing exeSha256).'
}
if ($null -eq $manifest.tray -or [string]::IsNullOrWhiteSpace([string]$manifest.tray.exeSha256)) {
  Fail 'Invalid manifest tray metadata (missing exeSha256).'
}
$stagedPkgPath = Join-Path $AppDir 'package.json'
if (-not (Test-Path -LiteralPath $stagedPkgPath -PathType Leaf)) {
  Fail "Missing staged app/package.json at $stagedPkgPath"
}
$stagedPkg = Get-Content -LiteralPath $stagedPkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
$expectedAppVersion = ([string]$stagedPkg.version).Trim()
if ([string]::IsNullOrWhiteSpace($expectedAppVersion) -or ([string]$manifest.version).Trim() -ne $expectedAppVersion) {
  Fail "Version mismatch between staged app/package.json ('$expectedAppVersion') and manifest.json ('$($manifest.version)')."
}

# 3. Verify bundled node.exe version, architecture, platform, and SHA-256
$actualSha = Get-Sha256Lower -FilePath $RuntimeNode -Label 'runtime\node.exe'
if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeSha256)) {
  $expSha = $ExpectedNodeSha256.Trim().ToLowerInvariant()
  if ($actualSha -ne $expSha) {
    Fail "Bundled runtime\node.exe SHA-256 mismatch. Expected: $expSha, Actual: $actualSha"
  }
}

$nodeIdentityLines = @(& $RuntimeNode -p "process.version + '|' + process.arch + '|' + process.platform" 2>&1 | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
if ($LASTEXITCODE -ne 0 -or $nodeIdentityLines.Count -eq 0) {
  Fail "Failed to execute bundled node.exe at $RuntimeNode (exit $LASTEXITCODE)"
}
$nodeIdentity = ([string]$nodeIdentityLines[$nodeIdentityLines.Count - 1]).Trim()
$expectedIdentity = "v$ExpectedNodeVersion|x64|win32"
if ($nodeIdentity -ne $expectedIdentity) {
  Fail "Bundled node.exe identity mismatch. Expected '$expectedIdentity', got '$nodeIdentity'"
}

# 3b. Verify staged WinSW binary SHA-256 and XML config
$actualWinSwSha = Get-Sha256Lower -FilePath $ServiceExe -Label 'service\MovieCatalogService.exe'
if (-not [string]::IsNullOrWhiteSpace($ExpectedWinSwSha256)) {
  $expWinSwSha = $ExpectedWinSwSha256.Trim().ToLowerInvariant()
  if ($actualWinSwSha -ne $expWinSwSha) {
    Fail "Staged service\MovieCatalogService.exe SHA-256 mismatch. Expected: $expWinSwSha, Actual: $actualWinSwSha"
  }
}
[xml]$parsedServiceXml = Get-Content -LiteralPath $ServiceXml -Raw -Encoding UTF8
if ($null -eq $parsedServiceXml -or $null -eq $parsedServiceXml.service -or $null -eq $parsedServiceXml.service.serviceaccount) {
  Fail "MovieCatalogService.xml has missing <service> or <serviceaccount> element."
}
if ($parsedServiceXml.service.id -ne 'MovieCatalogService' -or $parsedServiceXml.service.serviceaccount.user -ne 'LocalService') {
  Fail "Invalid MovieCatalogService.xml identity or serviceaccount configuration."
}
$pipeEnvNode = @($parsedServiceXml.service.env | Where-Object { $null -ne $_ -and $_.name -eq 'PIPE_NAME' }) | Select-Object -First 1
if ($null -eq $pipeEnvNode -or [string]::IsNullOrWhiteSpace([string]$pipeEnvNode.value)) {
  Fail "MovieCatalogService.xml missing PIPE_NAME environment entry."
}

# 3c. Verify PipeHost & Tray SHA-256 checksums + PE x64 / WindowsGui subsystem header
$actualPipeHostSha = Get-Sha256Lower -FilePath $PipeHostExe -Label 'app\native\MovieCatalog.PipeHost.exe'
$expectedManifestPipeSha = ([string]$manifest.pipeHost.exeSha256).Trim().ToLowerInvariant()
if ($actualPipeHostSha -ne $expectedManifestPipeSha) {
  Fail "Staged app\native\MovieCatalog.PipeHost.exe SHA-256 mismatch. Expected: $expectedManifestPipeSha, Actual: $actualPipeHostSha"
}
$actualTraySha = Get-Sha256Lower -FilePath $TrayExe -Label 'tray\MovieCatalog.Tray.exe'
$expectedManifestTraySha = ([string]$manifest.tray.exeSha256).Trim().ToLowerInvariant()
if ($actualTraySha -ne $expectedManifestTraySha) {
  Fail "Staged tray\MovieCatalog.Tray.exe SHA-256 mismatch. Expected: $expectedManifestTraySha, Actual: $actualTraySha"
}

function Read-PeHeaderInfo([string]$ExePath) {
  $fs = [System.IO.File]::OpenRead($ExePath)
  $br = $null
  try {
    if ($fs.Length -lt 0x40) { Fail "Executable is truncated (smaller than DOS header): $ExePath" }
    $br = New-Object System.IO.BinaryReader($fs)
    $dosMagic = $br.ReadUInt16()
    if ($dosMagic -ne 0x5A4D) { Fail "Not a valid PE MZ header: $ExePath" }
    $fs.Seek(0x3C, [System.IO.SeekOrigin]::Begin) | Out-Null
    $peOffset = $br.ReadInt32()
    if ($peOffset -lt 0 -or ($peOffset + 96) -gt $fs.Length) {
      Fail "Invalid PE header offset ($peOffset) in: $ExePath"
    }
    $fs.Seek($peOffset, [System.IO.SeekOrigin]::Begin) | Out-Null
    $peSig = $br.ReadUInt32()
    if ($peSig -ne 0x00004550) { Fail "Not a valid PE signature: $ExePath" }
    $machine = $br.ReadUInt16()
    $fs.Seek(18, [System.IO.SeekOrigin]::Current) | Out-Null # skip remainder of COFF header to OptionalHeader
    $optMagic = $br.ReadUInt16()
    $fs.Seek(66, [System.IO.SeekOrigin]::Current) | Out-Null # offset 68 in PE32/PE32+ OptionalHeader is Subsystem
    $subsystem = $br.ReadUInt16()
    return [ordered]@{ Machine = [int]$machine; OptionalMagic = [int]$optMagic; Subsystem = [int]$subsystem }
  } finally {
    if ($null -ne $br) { $br.Dispose() }
    $fs.Dispose()
  }
}

$pipeHostPe = Read-PeHeaderInfo -ExePath $PipeHostExe
if ($null -eq $pipeHostPe) {
  Fail "Failed to inspect PE header for MovieCatalog.PipeHost.exe."
}
if ($pipeHostPe.Machine -ne 0x8664) {
  Fail ("MovieCatalog.PipeHost.exe is not x64 (Machine=0x{0:X4})." -f $pipeHostPe.Machine)
}
$trayPe = Read-PeHeaderInfo -ExePath $TrayExe
if ($null -eq $trayPe) {
  Fail "Failed to inspect PE header for MovieCatalog.Tray.exe."
}
if ($trayPe.Machine -ne 0x8664 -or $trayPe.Subsystem -ne 2) {
  Fail ("MovieCatalog.Tray.exe must be an x64 Windows GUI (WinExe) binary (Machine=0x{0:X4}, Subsystem={1})." -f $trayPe.Machine, $trayPe.Subsystem)
}

# Verify Windows PE FileVersion metadata on PipeHost and Tray matches app/package.json version
$pipeVerInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($PipeHostExe)
if ([string]::IsNullOrWhiteSpace($pipeVerInfo.FileVersion) -or (-not $pipeVerInfo.FileVersion.StartsWith($expectedAppVersion))) {
  Fail "MovieCatalog.PipeHost.exe FileVersion mismatch: expected prefix '$expectedAppVersion', got '$($pipeVerInfo.FileVersion)'."
}
$trayVerInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($TrayExe)
if ([string]::IsNullOrWhiteSpace($trayVerInfo.FileVersion) -or (-not $trayVerInfo.FileVersion.StartsWith($expectedAppVersion))) {
  Fail "MovieCatalog.Tray.exe FileVersion mismatch: expected prefix '$expectedAppVersion', got '$($trayVerInfo.FileVersion)'."
}

# 4. Verify required entry points, scripts, static assets, and fonts
$requiredAppFiles = @(
  'package.json',
  'package-lock.json',
  'server.js',
  'index.html',
  'config.example.json',
  'Start.bat',
  'Stop.bat',
  'scripts\supervisor.js',
  'scripts\print-urls.js',
  'scripts\stop-service.js',
  'server\config.js',
  'server\logger.js',
  'server\stop-file.js',
  'server\pipe-bridge.js',
  'native\MovieCatalog.PipeHost.exe',
  'server\auth\auth.js',
  'server\orders\order-manager.js',
  'server\realtime\ws-server.js',
  'backend\constants.js',
  'backend\indexer.js',
  'backend\scanner.js',
  'backend\thumbs.js',
  'backend\watcher.js',
  'js\package.json',
  'js\app.js',
  'js\boot.js',
  'js\config.js',
  'js\store.js',
  'css\themes.css',
  'css\main.css',
  'css\components.css',
  'css\modals.css',
  'css\admin.css',
  'css\mobile.css',
  'css\print.css',
  'assets\fonts\Vazirmatn-Variable.woff2',
  'assets\fonts\OFL.txt'
)
foreach ($rel in $requiredAppFiles) {
  $full = Join-Path $AppDir $rel
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Fail "Missing required runtime file in app/: $rel"
  }
}

# 5. Verify forbidden dev/test/secret/mutable files are NOT in package
$forbiddenTopPaths = @(
  '.git', '.github', '.aistudio', 'test', 'docs', 'data', 'logs', 'Library',
  'config.json', 'bun.lock', 'eslint.config.js', 'install.bat',
  'test-results', 'playwright-report', '.env', '.env.local',
  'scripts\run-tests.js', 'scripts\bench.js', 'scripts\bench-lag-monitor.js',
  'scripts\make-fixture-library.js'
)
foreach ($rel in $forbiddenTopPaths) {
  $full = Join-Path $AppDir $rel
  if (Test-Path -LiteralPath $full) {
    Fail "Forbidden development/mutable path found in staged app/: $rel"
  }
}

$forbiddenPatterns = @(
  Get-ChildItem -LiteralPath $AppDir -Recurse -Force;
  Get-ChildItem -LiteralPath $ServiceDir -Recurse -Force;
  Get-ChildItem -LiteralPath $TrayDir -Recurse -Force
) | Where-Object {
  ($_.Name -like '.env*') -or ($_.Name -eq 'Thumbs.db') -or ($_.Name -eq '.DS_Store') -or
  ($_.Name -like '*.log') -or ($_.Name -like '*.pid') -or ($_.Name -like '*.pdb')
}
if ($forbiddenPatterns) {
  $firstBad = ($forbiddenPatterns | Select-Object -First 1).FullName
  Fail "Forbidden artifact, symbol, or log file found inside staged package: $firstBad"
}

# 6. Verify production node_modules (no devDeps, no Linux native binaries)
$nodeModulesDir = Join-Path $AppDir 'node_modules'
if (-not (Test-Path -LiteralPath $nodeModulesDir -PathType Container)) {
  Fail 'Missing app\node_modules directory.'
}
foreach ($devMod in @('eslint', 'playwright', 'playwright-core')) {
  if (Test-Path -LiteralPath (Join-Path $nodeModulesDir $devMod)) {
    Fail "Development dependency '$devMod' should not be installed in production app\node_modules."
  }
}

$linuxBinaries = Get-ChildItem -LiteralPath $nodeModulesDir -Recurse -Force -ErrorAction SilentlyContinue | Where-Object {
  $_.FullName -match 'sharp-linux|linux-x64|linux-arm64' -or ($_.Extension -eq '.so')
}
if ($linuxBinaries) {
  $firstLinux = ($linuxBinaries | Select-Object -First 1).FullName
  Fail "Linux native binary detected in app\node_modules (must be built on Windows): $firstLinux"
}

# 7. Probe runtime modules using bundled node.exe
$probeScript = @'
const fs = require('fs');
const os = require('os');
const path = require('path');
const appDir = process.cwd();

(async () => {
  const expressPkg = require(path.join(appDir, 'node_modules', 'express', 'package.json'));
  const express = require(path.join(appDir, 'node_modules', 'express'));
  if (typeof express !== 'function') throw new Error('express failed to export function');

  const wsPkg = require(path.join(appDir, 'node_modules', 'ws', 'package.json'));
  const ws = require(path.join(appDir, 'node_modules', 'ws'));
  if (typeof ws.WebSocketServer !== 'function') throw new Error('ws.WebSocketServer missing');

  const srv = require(path.join(appDir, 'server.js'));
  if (typeof srv.createServer !== 'function') throw new Error('server.js createServer missing');

  const sharpDirExists = fs.existsSync(path.join(appDir, 'node_modules', 'sharp'));
  let sharpLoaded = false;
  let sharpVersion = null;
  let sharpWebpBytes = 0;
  let sharpError = null;

  try {
    const sharpPkg = require(path.join(appDir, 'node_modules', 'sharp', 'package.json'));
    sharpVersion = sharpPkg.version;
    const sharp = require(path.join(appDir, 'node_modules', 'sharp'));
    const out = await sharp({
      create: { width: 4, height: 4, channels: 4, background: { r: 20, g: 180, b: 90, alpha: 1 } }
    }).resize({ width: 2 }).webp({ quality: 75 }).toBuffer();
    if (!Buffer.isBuffer(out) || out.length < 12 ||
        out.slice(0, 4).toString('ascii') !== 'RIFF' ||
        out.slice(8, 12).toString('ascii') !== 'WEBP') {
      throw new Error('sharp WebP output header invalid');
    }
    sharpLoaded = true;
    sharpWebpBytes = out.length;
  } catch (err) {
    sharpError = err && err.message ? err.message : String(err);
  }

  const { createThumbService } = require(path.join(appDir, 'backend', 'thumbs'));
  const tmpThumbs = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-verify-thumbs-'));
  let fallbackOk = false;
  try {
    const thumbSvc = createThumbService({ thumbsDir: tmpThumbs, loadSharp: () => null, log: () => {} });
    const res = await thumbSvc.get('nonexistent.jpg', 1000, 300);
    fallbackOk = (res === null);
  } finally {
    fs.rmSync(tmpThumbs, { recursive: true, force: true });
  }
  if (!fallbackOk) throw new Error('backend/thumbs fallback did not return null');

  console.log(JSON.stringify({
    nodeVersion: process.version,
    arch: process.arch,
    platform: process.platform,
    expressVersion: expressPkg.version,
    wsVersion: wsPkg.version,
    sharpDirExists,
    sharpLoaded,
    sharpVersion,
    sharpWebpBytes,
    sharpError,
    thumbsFallbackVerified: fallbackOk
  }));
  process.exit(0);
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
'@

$tmpProbe = Join-Path ([System.IO.Path]::GetTempPath()) ('mc-verify-probe-' + [System.Guid]::NewGuid().ToString('N') + '.cjs')
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($tmpProbe, ($probeScript + "`n"), $utf8NoBom)

Push-Location $AppDir
try {
  $probeLines = @(& $RuntimeNode $tmpProbe 2>&1)
  if ($LASTEXITCODE -ne 0) {
    Fail "Bundled runtime module verification failed inside $AppDir (exit $LASTEXITCODE): $($probeLines -join "`n")"
  }
  $nonEmptyProbe = @($probeLines | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
  if ($nonEmptyProbe.Count -eq 0) {
    Fail "Bundled runtime module verification produced no output inside $AppDir."
  }
  $probeOut = ([string]$nonEmptyProbe[$nonEmptyProbe.Count - 1]).Trim()
} finally {
  Pop-Location
  Remove-Item -LiteralPath $tmpProbe -Force -ErrorAction SilentlyContinue
}

try {
  $probe = $probeOut | ConvertFrom-Json
} catch {
  Fail "Bundled runtime module verification returned invalid JSON ('$probeOut'): $_"
}
if ($null -eq $probe) {
  Fail "Bundled runtime module verification parsed as null ('$probeOut')."
}
if ($probe.sharpDirExists -and -not $probe.sharpLoaded) {
  Fail "sharp is installed in node_modules but failed native verification: $($probe.sharpError)"
}
if ($RequireSharp -and -not $probe.sharpLoaded) {
  Fail "sharp is required (-RequireSharp) but is not available: $($probe.sharpError)"
}

# 8. Verify headless Tray companion startup, single-instance guard, and SCM query
# Use explicit ProcessStartInfo stdout/stderr redirection so WinExe (Windows GUI subsystem)
# output is deterministically captured without PowerShell console-detachment quirks.
$trayPsi = New-Object System.Diagnostics.ProcessStartInfo
$trayPsi.FileName = $TrayExe
$trayPsi.Arguments = '--verify-startup'
$trayPsi.WorkingDirectory = $TrayDir
$trayPsi.UseShellExecute = $false
$trayPsi.CreateNoWindow = $true
$trayPsi.RedirectStandardOutput = $true
$trayPsi.RedirectStandardError = $true

$trayProc = New-Object System.Diagnostics.Process
$trayProc.StartInfo = $trayPsi
try {
  if (-not $trayProc.Start()) {
    Fail "Failed to launch $TrayExe --verify-startup."
  }
  $stdoutTask = $trayProc.StandardOutput.ReadToEndAsync()
  $stderrTask = $trayProc.StandardError.ReadToEndAsync()
  if (-not $trayProc.WaitForExit(20000)) {
    try { $trayProc.Kill() } catch { }
    Fail "MovieCatalog.Tray.exe --verify-startup timed out after 20s."
  }
  $trayStdout = $stdoutTask.GetAwaiter().GetResult()
  $trayStderr = $stderrTask.GetAwaiter().GetResult()
  $trayExitCode = $trayProc.ExitCode
} finally {
  $trayProc.Dispose()
}

if ($trayExitCode -ne 0) {
  Fail "MovieCatalog.Tray.exe --verify-startup exited with code $trayExitCode. Stdout: '$trayStdout' Stderr: '$trayStderr'"
}
$trayVerifyLines = @(([string]$trayStdout) -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
if ($trayVerifyLines.Count -eq 0) {
  Fail "MovieCatalog.Tray.exe --verify-startup produced no stdout output (exit $trayExitCode). Stderr: '$trayStderr'"
}
$trayVerifyJson = ([string]$trayVerifyLines[$trayVerifyLines.Count - 1]).Trim()
try {
  $trayVerify = $trayVerifyJson | ConvertFrom-Json
} catch {
  Fail "MovieCatalog.Tray.exe --verify-startup returned invalid JSON ('$trayVerifyJson'): $_"
}
if ($null -eq $trayVerify -or -not $trayVerify.verifyStartupOk -or -not $trayVerify.singleInstanceOk) {
  Fail "MovieCatalog.Tray.exe --verify-startup returned invalid health payload: $trayVerifyJson"
}

# Calculate total staged package size
$measure = Get-ChildItem -LiteralPath $PackageDir -Recurse -File -Force | Measure-Object -Property Length -Sum
$totalBytes = if ($null -ne $measure -and $null -ne $measure.Sum) { [long]$measure.Sum } else { 0L }
$sizeMB = [Math]::Round($totalBytes / 1MB, 2)

$summary = [ordered]@{
  verified = $true
  packageDir = $PackageDir
  version = $manifest.version
  nodeVersion = $probe.nodeVersion
  architecture = $probe.arch
  platform = $probe.platform
  nodeExeSha256 = $actualSha
  winSwVersion = "v$ExpectedWinSwVersion"
  winSwSha256 = $actualWinSwSha
  pipeHostSha256 = $actualPipeHostSha
  trayExeSha256 = $actualTraySha
  trayGuiSubsystem = $trayPe.Subsystem
  trayVerifyStartupOk = [bool]$trayVerify.verifyStartupOk
  expressVersion = $probe.expressVersion
  wsVersion = $probe.wsVersion
  sharpAvailable = [bool]$probe.sharpLoaded
  sharpVersion = $probe.sharpVersion
  sharpWebpBytes = $probe.sharpWebpBytes
  thumbsFallbackVerified = [bool]$probe.thumbsFallbackVerified
  totalBytes = [long]$totalBytes
  totalSizeMB = $sizeMB
}

Write-Output ($summary | ConvertTo-Json -Depth 4)
