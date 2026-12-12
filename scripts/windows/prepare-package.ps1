[CmdletBinding()]
param(
  [string]$RepoRoot = '',
  [string]$OutputDir = '',
  [string]$NodeVersion = '22.23.5',
  [string]$NodeSha256 = '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a',
  [string]$NodeExePath = '',
  [string]$WinSwVersion = '2.14.2',
  [string]$WinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448',
  [string]$WinSwExePath = '',
  [string]$BaselineCommit = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Fail([string]$Message) {
  Write-Error $Message
  exit 1
}

function Write-Utf8NoBom([string]$Path, [string]$Content) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Copy-FilteredTree([string]$SourceDir, [string]$DestDir) {
  if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
    Fail "Required directory missing: $SourceDir"
  }
  $null = New-Item -ItemType Directory -Path $DestDir -Force

  $excludedNames = @(
    'Thumbs.db', 'Desktop.ini', '.DS_Store', '.AppleDouble', '.LSOverride',
    'bun.lock', 'config.json'
  )

  foreach ($entry in Get-ChildItem -LiteralPath $SourceDir -Force) {
    $name = $entry.Name
    if (($name -like '.env*') -or ($name -like '.git*') -or ($excludedNames -contains $name)) {
      continue
    }
    if (($name -like '*.tmp') -or ($name -like '*.temp') -or ($name -like '*.log')) {
      continue
    }

    $targetPath = Join-Path $DestDir $name
    if ($entry.PSIsContainer) {
      Copy-FilteredTree -SourceDir $entry.FullName -DestDir $targetPath
    } else {
      Copy-Item -LiteralPath $entry.FullName -Destination $targetPath -Force
    }
  }
}

# Resolve repository root
if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
  $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
} else {
  $RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
}

if ([string]::IsNullOrWhiteSpace($OutputDir)) {
  $OutputDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'MovieCatalog-Stage', 'MovieCatalog-Windows-x64')
} else {
  $OutputDir = [System.IO.Path]::GetFullPath($OutputDir)
}

# Confirm Windows x64 host
$isWindowsHost = ($env:OS -eq 'Windows_NT')
if (-not $isWindowsHost) {
  Fail 'prepare-package.ps1 must run on Windows x64 so production and native dependencies match the target platform.'
}
$arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
if ($arch -ne 'X64' -and $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
  Fail "Expected Windows x64 host architecture, found: $arch ($($env:PROCESSOR_ARCHITECTURE))"
}

# Guard against staging inside the tracked repository directory when avoidable
$normalizedRepo = $RepoRoot.TrimEnd('\', '/') + '\'
$normalizedOut = $OutputDir.TrimEnd('\', '/') + '\'
if ($normalizedOut.StartsWith($normalizedRepo, [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Warning "OutputDir ($OutputDir) is inside RepoRoot ($RepoRoot). Prefer an external staging directory so the source tree remains clean."
}

# Validate required source files before staging
$requiredFiles = @(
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
  'scripts\windows\MovieCatalogService.xml',
  'scripts\windows\WinSW-LICENSE.txt',
  'scripts\windows\service-common.ps1',
  'scripts\windows\install-service.ps1',
  'scripts\windows\start-service.ps1',
  'scripts\windows\stop-service.ps1',
  'scripts\windows\status-service.ps1',
  'scripts\windows\uninstall-service.ps1',
  'scripts\windows\manage-firewall.ps1',
  'scripts\windows\installer-actions.ps1',
  'scripts\windows\install-tray-startup.ps1',
  'scripts\windows\uninstall-tray-startup.ps1',
  'server\pipe-bridge.js',
  'windows\MovieCatalog.sln',
  'windows\src\MovieCatalog.PipeCore\PipeJson.cs',
  'windows\src\MovieCatalog.PipeCore\PipeProtocol.cs',
  'windows\src\MovieCatalog.PipeCore\NamedPipeSecurity.cs',
  'windows\src\MovieCatalog.PipeCore\WindowsNamedPipeTransport.cs',
  'windows\src\MovieCatalog.PipeHost\MovieCatalog.PipeHost.csproj',
  'windows\src\MovieCatalog.Tray.Core\MovieCatalog.Tray.Core.csproj',
  'windows\src\MovieCatalog.Tray\MovieCatalog.Tray.csproj',
  'assets\fonts\Vazirmatn-Variable.woff2',
  'assets\fonts\OFL.txt',
  'js\package.json',
  'js\app.js',
  'js\boot.js',
  'js\store.js',
  'css\themes.css',
  'css\main.css',
  'css\components.css',
  'css\modals.css',
  'css\admin.css',
  'css\mobile.css',
  'css\print.css'
)
foreach ($rel in $requiredFiles) {
  $full = Join-Path $RepoRoot $rel
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Fail "Required runtime file missing from repository: $full"
  }
}

$requiredDirs = @('server', 'backend', 'css', 'js', 'assets')
foreach ($relDir in $requiredDirs) {
  $fullDir = Join-Path $RepoRoot $relDir
  if (-not (Test-Path -LiteralPath $fullDir -PathType Container)) {
    Fail "Required runtime directory missing from repository: $fullDir"
  }
}

# Read package metadata (single authoritative version source)
$pkgJson = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$appVersion = ([string]$pkgJson.version).Trim()
if ($appVersion -notmatch '^\d+\.\d+\.\d+$') {
  Fail "Could not read valid Major.Minor.Patch version from package.json (got '$appVersion')."
}
$appVersionNumeric = "$appVersion.0"

# Resolve baseline commit without failing when .git is absent
if ([string]::IsNullOrWhiteSpace($BaselineCommit)) {
  if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_SHA)) {
    $BaselineCommit = $env:GITHUB_SHA
  } elseif (Test-Path -LiteralPath (Join-Path $RepoRoot '.git')) {
    try {
      $gitCmd = Get-Command git -ErrorAction SilentlyContinue
      if ($gitCmd) {
        $sha = & git -C $RepoRoot rev-parse HEAD 2>$null
        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($sha)) {
          $BaselineCommit = $sha.Trim()
        }
      }
    } catch { }
  }
}
if ([string]::IsNullOrWhiteSpace($BaselineCommit)) {
  $BaselineCommit = 'unknown'
}

# Verify npm and host Node version match pinned NodeVersion for native ABI parity
$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCmd) {
  $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
}
if (-not $npmCmd) {
  Fail 'npm is required on the build host to run reproducible npm ci --omit=dev.'
}
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
}
if (-not $nodeCmd) {
  Fail 'node.exe is required on the build host alongside npm.'
}
$hostNodeInfo = (& $nodeCmd.Source -p "process.version + '|' + process.arch + '|' + process.platform").Trim()
$expectedHostInfo = "v$NodeVersion|x64|win32"
if ($hostNodeInfo -ne $expectedHostInfo) {
  Fail "Build host Node mismatch: expected '$expectedHostInfo', found '$hostNodeInfo'. Pin Node v$NodeVersion x64 on the build runner."
}

# Verify .NET 8 SDK for building PipeHost (net48) and self-contained win-x64 Tray
$dotnetCmd = Get-Command dotnet -ErrorAction SilentlyContinue
if (-not $dotnetCmd) {
  Fail '.NET 8 SDK (dotnet) is required on the build host to compile MovieCatalog.PipeHost.exe and MovieCatalog.Tray.exe.'
}
$dotnetVersion = (& $dotnetCmd.Source --version 2>$null)
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($dotnetVersion)) {
  Fail 'Failed to query dotnet --version on build host.'
}

# Recreate clean staging tree
if (Test-Path -LiteralPath $OutputDir) {
  Remove-Item -LiteralPath $OutputDir -Recurse -Force
}
$RuntimeDir = Join-Path $OutputDir 'runtime'
$AppDir = Join-Path $OutputDir 'app'
$AppNativeDir = Join-Path $AppDir 'native'
$ServiceDir = Join-Path $OutputDir 'service'
$TrayDir = Join-Path $OutputDir 'tray'
$null = New-Item -ItemType Directory -Path $RuntimeDir -Force
$null = New-Item -ItemType Directory -Path $AppDir -Force
$null = New-Item -ItemType Directory -Path $AppNativeDir -Force
$null = New-Item -ItemType Directory -Path $ServiceDir -Force
$null = New-Item -ItemType Directory -Path $TrayDir -Force

# Acquire and verify official pinned win-x64 node.exe
$StagedNodeExe = Join-Path $RuntimeDir 'node.exe'
$NodeSourceUrl = "https://nodejs.org/dist/v$NodeVersion/win-x64/node.exe"

if (-not [string]::IsNullOrWhiteSpace($NodeExePath)) {
  if (-not (Test-Path -LiteralPath $NodeExePath -PathType Leaf)) {
    Fail "Specified -NodeExePath does not exist: $NodeExePath"
  }
  Copy-Item -LiteralPath $NodeExePath -Destination $StagedNodeExe -Force
} else {
  [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
  $downloaded = $false
  $lastErr = $null
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    try {
      Invoke-WebRequest -Uri $NodeSourceUrl -OutFile $StagedNodeExe -UseBasicParsing -TimeoutSec 120
      $downloaded = $true
      break
    } catch {
      $lastErr = $_
      if ($attempt -lt 3) { Start-Sleep -Seconds (2 * $attempt) }
    }
  }
  if (-not $downloaded) {
    Fail "Failed to download official Node runtime from $NodeSourceUrl : $lastErr"
  }
}

$actualNodeSha = (Get-FileHash -LiteralPath $StagedNodeExe -Algorithm SHA256).Hash.ToLowerInvariant()
if (-not [string]::IsNullOrWhiteSpace($NodeSha256)) {
  $expectedSha = $NodeSha256.Trim().ToLowerInvariant()
  if ($actualNodeSha -ne $expectedSha) {
    Fail "SHA-256 mismatch for runtime\node.exe. Expected: $expectedSha, Actual: $actualNodeSha"
  }
}

$stagedNodeInfo = (& $StagedNodeExe -p "process.version + '|' + process.arch + '|' + process.platform").Trim()
if ($stagedNodeInfo -ne $expectedHostInfo) {
  Fail "Staged node.exe check failed: expected '$expectedHostInfo', got '$stagedNodeInfo'"
}

# Acquire and verify official pinned WinSW x64 wrapper executable
$StagedWinSwExe = Join-Path $ServiceDir 'MovieCatalogService.exe'
$WinSwSourceUrl = "https://github.com/winsw/winsw/releases/download/v$WinSwVersion/WinSW-x64.exe"

if (-not [string]::IsNullOrWhiteSpace($WinSwExePath)) {
  if (-not (Test-Path -LiteralPath $WinSwExePath -PathType Leaf)) {
    Fail "Specified -WinSwExePath does not exist: $WinSwExePath"
  }
  Copy-Item -LiteralPath $WinSwExePath -Destination $StagedWinSwExe -Force
} else {
  [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
  $downloadedWinSw = $false
  $lastWinSwErr = $null
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    try {
      Invoke-WebRequest -Uri $WinSwSourceUrl -OutFile $StagedWinSwExe -UseBasicParsing -TimeoutSec 120
      $downloadedWinSw = $true
      break
    } catch {
      $lastWinSwErr = $_
      if ($attempt -lt 3) { Start-Sleep -Seconds (2 * $attempt) }
    }
  }
  if (-not $downloadedWinSw) {
    Fail "Failed to download official WinSW binary from $WinSwSourceUrl : $lastWinSwErr"
  }
}

$actualWinSwSha = (Get-FileHash -LiteralPath $StagedWinSwExe -Algorithm SHA256).Hash.ToLowerInvariant()
if (-not [string]::IsNullOrWhiteSpace($WinSwSha256)) {
  $expectedWinSwSha = $WinSwSha256.Trim().ToLowerInvariant()
  if ($actualWinSwSha -ne $expectedWinSwSha) {
    Fail "SHA-256 mismatch for service\MovieCatalogService.exe. Expected: $expectedWinSwSha, Actual: $actualWinSwSha"
  }
}

foreach ($svcFile in @(
  'MovieCatalogService.xml',
  'WinSW-LICENSE.txt',
  'service-common.ps1',
  'install-service.ps1',
  'start-service.ps1',
  'stop-service.ps1',
  'status-service.ps1',
  'uninstall-service.ps1',
  'manage-firewall.ps1',
  'installer-actions.ps1'
)) {
  Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\windows\$svcFile") -Destination (Join-Path $ServiceDir $svcFile) -Force
}

# Copy explicit allow-listed application files into app/
$rootRuntimeFiles = @(
  'package.json',
  'package-lock.json',
  'server.js',
  'index.html',
  'config.example.json',
  'Start.bat',
  'Stop.bat'
)
foreach ($f in $rootRuntimeFiles) {
  Copy-Item -LiteralPath (Join-Path $RepoRoot $f) -Destination (Join-Path $AppDir $f) -Force
}

foreach ($dirName in $requiredDirs) {
  Copy-FilteredTree -SourceDir (Join-Path $RepoRoot $dirName) -DestDir (Join-Path $AppDir $dirName)
}

$AppScriptsDir = Join-Path $AppDir 'scripts'
$null = New-Item -ItemType Directory -Path $AppScriptsDir -Force
foreach ($scriptRel in @('supervisor.js', 'print-urls.js', 'stop-service.js')) {
  Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\$scriptRel") -Destination (Join-Path $AppScriptsDir $scriptRel) -Force
}

# Install production dependencies reproducibly for Windows x64 from package-lock.json
Push-Location $AppDir
try {
  & $npmCmd.Source ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {
    Fail "npm ci --omit=dev failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

# Build tiny net48 ACL-hardened Named Pipe host helper into app\native\ with unified version metadata
$pipeHostProj = Join-Path $RepoRoot 'windows\src\MovieCatalog.PipeHost\MovieCatalog.PipeHost.csproj'
$tmpPipeBuildOut = Join-Path ([System.IO.Path]::GetTempPath()) ('mc-pipehost-out-' + [System.Guid]::NewGuid().ToString('N'))
try {
  & $dotnetCmd.Source build $pipeHostProj `
    -c Release `
    -p:PlatformTarget=x64 `
    -p:GenerateAssemblyInfo=true `
    -p:Version=$appVersion `
    -p:AssemblyVersion=$appVersionNumeric `
    -p:FileVersion=$appVersionNumeric `
    -p:InformationalVersion=$appVersion `
    -p:Product=MovieCatalog `
    -p:Company=MovieCatalog `
    -o $tmpPipeBuildOut `
    --nologo
  if ($LASTEXITCODE -ne 0) {
    Fail "Failed to build MovieCatalog.PipeHost.csproj (exit code $LASTEXITCODE)"
  }
  $builtPipeHost = Join-Path $tmpPipeBuildOut 'MovieCatalog.PipeHost.exe'
  if (-not (Test-Path -LiteralPath $builtPipeHost -PathType Leaf)) {
    Fail "MovieCatalog.PipeHost.exe missing after build at $builtPipeHost"
  }
  $StagedPipeHostExe = Join-Path $AppNativeDir 'MovieCatalog.PipeHost.exe'
  Copy-Item -LiteralPath $builtPipeHost -Destination $StagedPipeHostExe -Force
  $builtPipeCfg = Join-Path $tmpPipeBuildOut 'MovieCatalog.PipeHost.exe.config'
  if (Test-Path -LiteralPath $builtPipeCfg -PathType Leaf) {
    Copy-Item -LiteralPath $builtPipeCfg -Destination (Join-Path $AppNativeDir 'MovieCatalog.PipeHost.exe.config') -Force
  }
} finally {
  if (Test-Path -LiteralPath $tmpPipeBuildOut) {
    Remove-Item -LiteralPath $tmpPipeBuildOut -Recurse -Force -ErrorAction SilentlyContinue
  }
}
$actualPipeHostSha = (Get-FileHash -LiteralPath (Join-Path $AppNativeDir 'MovieCatalog.PipeHost.exe') -Algorithm SHA256).Hash.ToLowerInvariant()

# Publish self-contained single-file WinForms Tray companion into tray\ with unified version metadata
$trayProj = Join-Path $RepoRoot 'windows\src\MovieCatalog.Tray\MovieCatalog.Tray.csproj'
& $dotnetCmd.Source publish $trayProj `
  -c Release `
  -r win-x64 `
  --self-contained true `
  -p:PublishSingleFile=true `
  -p:EnableCompressionInSingleFile=true `
  -p:IncludeNativeLibrariesForSelfExtract=true `
  -p:GenerateAssemblyInfo=true `
  -p:Version=$appVersion `
  -p:AssemblyVersion=$appVersionNumeric `
  -p:FileVersion=$appVersionNumeric `
  -p:InformationalVersion=$appVersion `
  -p:Product=MovieCatalog `
  -p:Company=MovieCatalog `
  -p:DebugType=None `
  -p:DebugSymbols=false `
  -o $TrayDir `
  --nologo
if ($LASTEXITCODE -ne 0) {
  Fail "Failed to publish MovieCatalog.Tray.csproj (exit code $LASTEXITCODE)"
}
Get-ChildItem -LiteralPath $TrayDir -Filter '*.pdb' -Recurse -Force -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
$StagedTrayExe = Join-Path $TrayDir 'MovieCatalog.Tray.exe'
if (-not (Test-Path -LiteralPath $StagedTrayExe -PathType Leaf)) {
  Fail "MovieCatalog.Tray.exe missing after publish at $StagedTrayExe"
}
$actualTrayExeSha = (Get-FileHash -LiteralPath $StagedTrayExe -Algorithm SHA256).Hash.ToLowerInvariant()

foreach ($trayScript in @('install-tray-startup.ps1', 'uninstall-tray-startup.ps1')) {
  Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\windows\$trayScript") -Destination (Join-Path $TrayDir $trayScript) -Force
}

# Inspect sharp optional dependency inside staged app/ using bundled node.exe
$sharpProbeScript = @'
const path = require('path');
const appDir = process.cwd();
let installed = false;
let version = null;
let functional = false;
let note = '';
(async () => {
  try {
    const pkg = require(path.join(appDir, 'node_modules', 'sharp', 'package.json'));
    version = pkg.version;
    const sharp = require(path.join(appDir, 'node_modules', 'sharp'));
    const buf = await sharp({
      create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 128, b: 255, alpha: 1 } }
    }).resize({ width: 2 }).webp({ quality: 75 }).toBuffer();
    if (Buffer.isBuffer(buf) && buf.length >= 12) {
      installed = true;
      functional = true;
      note = 'Windows x64 native sharp loaded and converted WebP successfully';
    } else {
      installed = true;
      note = 'sharp loaded but returned unexpected output buffer';
    }
  } catch (err) {
    note = err && err.message ? err.message : String(err);
  }
  console.log(JSON.stringify({ installed, version, functional, note }));
  process.exit(0);
})();
'@

$tmpSharpProbe = Join-Path ([System.IO.Path]::GetTempPath()) ('mc-sharp-probe-' + [System.Guid]::NewGuid().ToString('N') + '.cjs')
Write-Utf8NoBom -Path $tmpSharpProbe -Content ($sharpProbeScript + "`n")
Push-Location $AppDir
try {
  $sharpLines = @(& $StagedNodeExe $tmpSharpProbe)
  if ($LASTEXITCODE -ne 0) {
    Fail 'Failed to probe sharp inside staged package.'
  }
  $sharpJson = (($sharpLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) | Select-Object -Last 1).Trim()
} finally {
  Pop-Location
  Remove-Item -LiteralPath $tmpSharpProbe -Force -ErrorAction SilentlyContinue
}
$sharpStatus = $sharpJson | ConvertFrom-Json

# Write manifest.json (UTF-8 without BOM)
$manifest = [ordered]@{
  packageName = 'MovieCatalog'
  version = $appVersion
  targetPlatform = 'win32'
  architecture = 'x64'
  nodeVersion = "v$NodeVersion"
  nodeSourceUrl = $NodeSourceUrl
  nodeExeSha256 = $actualNodeSha
  baselineCommit = $BaselineCommit
  dependencyInstallMethod = 'npm ci --omit=dev --no-audit --no-fund'
  sharp = [ordered]@{
    installed = [bool]$sharpStatus.installed
    version = $sharpStatus.version
    functional = [bool]$sharpStatus.functional
    note = [string]$sharpStatus.note
  }
  winsw = [ordered]@{
    version = "v$WinSwVersion"
    sourceUrl = $WinSwSourceUrl
    license = 'MIT (service/WinSW-LICENSE.txt)'
    exePath = 'service/MovieCatalogService.exe'
    exeSha256 = $actualWinSwSha
    configPath = 'service/MovieCatalogService.xml'
    serviceName = 'MovieCatalogService'
    serviceAccount = 'NT AUTHORITY\LocalService'
  }
  pipeHost = [ordered]@{
    exePath = 'app/native/MovieCatalog.PipeHost.exe'
    exeSha256 = $actualPipeHostSha
    targetFramework = 'net48'
    architecture = 'x64'
    pipeName = 'MovieCatalogServicePipe'
  }
  tray = [ordered]@{
    exePath = 'tray/MovieCatalog.Tray.exe'
    exeSha256 = $actualTrayExeSha
    targetFramework = 'net8.0-windows'
    architecture = 'x64'
    deploymentMode = 'self-contained single-file win-x64'
    startupScripts = @('tray/install-tray-startup.ps1', 'tray/uninstall-tray-startup.ps1')
  }
  entryPoints = [ordered]@{
    server = 'app/server.js'
    supervisor = 'app/scripts/supervisor.js'
    printUrls = 'app/scripts/print-urls.js'
    stopService = 'app/scripts/stop-service.js'
    tray = 'tray/MovieCatalog.Tray.exe'
  }
  packagedDirectories = @('server', 'backend', 'css', 'js', 'assets', 'scripts', 'native', 'node_modules')
  writablePathsNote = 'When run as a Windows Service (service\MovieCatalogService.xml), writable paths reside under %ProgramData%\MovieCatalog (data, Library, logs, run, config.json). Manual Start.bat execution preserves app-relative defaults unless overridden by env vars.'
  builtAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}
$manifestJson = $manifest | ConvertTo-Json -Depth 6
Write-Utf8NoBom -Path (Join-Path $OutputDir 'manifest.json') -Content ($manifestJson + "`n")

# Write README-Windows.txt
$readmeLines = @(
  "MovieCatalog v$appVersion - Windows x64 Package (Service + System Tray)",
  "======================================================================",
  "",
  "Layout:",
  "  runtime\node.exe                    Bundled Node.js v$NodeVersion (Windows x64)",
  "  app\                                Application source, assets, production node_modules, native\MovieCatalog.PipeHost.exe",
  "  service\                            WinSW v$WinSwVersion service wrapper, XML config, license, and PowerShell scripts",
  "  tray\                               Native Windows System Tray companion (MovieCatalog.Tray.exe) + HKCU startup scripts",
  "  manifest.json                       Package metadata, checksums, and dependency status",
  "",
  "1. Windows Service installation & management (run in an elevated Administrator PowerShell):",
  "  powershell -ExecutionPolicy Bypass -File service\install-service.ps1",
  "  powershell -ExecutionPolicy Bypass -File service\start-service.ps1",
  "  powershell -ExecutionPolicy Bypass -File service\stop-service.ps1",
  "  powershell -ExecutionPolicy Bypass -File service\uninstall-service.ps1",
  "",
  "2. System Tray companion (runs unprivileged as the signed-in Windows user):",
  "  Launch Tray manually:     tray\MovieCatalog.Tray.exe",
  "  Register at user sign-in: powershell -ExecutionPolicy Bypass -File tray\install-tray-startup.ps1",
  "  Remove from sign-in:      powershell -ExecutionPolicy Bypass -File tray\uninstall-tray-startup.ps1",
  "  Note: Choosing 'Exit Tray' closes only the tray UI and leaves MovieCatalogService running.",
  "",
  "3. Check service status (unprivileged):",
  "  powershell -ExecutionPolicy Bypass -File service\status-service.ps1",
  "",
  "4. Service runtime data & logs:",
  "  %ProgramData%\MovieCatalog\Library\      Poster library + .trash",
  "  %ProgramData%\MovieCatalog\data\         Catalog cache, orders, metadata, auth, backups, thumbs",
  "  %ProgramData%\MovieCatalog\logs\         Application + WinSW logs",
  "  %ProgramData%\MovieCatalog\config.json   Optional port/path overrides",
  "",
  "5. Manual interactive testing on desktop:",
  "  Double-click tray\MovieCatalog.Tray.exe (or click its notification-area icon) to verify:",
  "  - 'Open MovieCatalog' opens http://localhost:<port>/",
  "  - 'Service status: ...' opens Status window with LAN URLs and sanitized log excerpt",
  "  - Start / Restart / Stop control MovieCatalogService without UAC prompts once installed",
  "  - Closing Status window minimizes/hides without exiting Tray",
  "  - 'Exit Tray' removes the tray icon while MovieCatalogService keeps serving",
  "",
  "Manual fallback execution (when service is NOT installed/running):",
  "  app\Start.bat",
  "  or: runtime\node.exe app\scripts\supervisor.js"
)
Write-Utf8NoBom -Path (Join-Path $OutputDir 'README-Windows.txt') -Content (($readmeLines -join "`r`n") + "`r`n")

Write-Host "Prepared Windows x64 package at: $OutputDir"
Write-Host "Node runtime: v$NodeVersion (SHA-256: $actualNodeSha)"
Write-Host "WinSW wrapper: v$WinSwVersion (SHA-256: $actualWinSwSha)"
Write-Host "PipeHost binary: $actualPipeHostSha"
Write-Host "Tray binary: $actualTrayExeSha"
Write-Host "sharp status: installed=$($sharpStatus.installed), functional=$($sharpStatus.functional), version=$($sharpStatus.version)"
