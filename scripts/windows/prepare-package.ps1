[CmdletBinding()]
param(
  [string]$RepoRoot = '',
  [string]$OutputDir = '',
  [string]$NodeVersion = '22.23.5',
  [string]$NodeSha256 = '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a',
  [string]$NodeExePath = '',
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

# Read package metadata
$pkgJson = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$appVersion = [string]$pkgJson.version
if ([string]::IsNullOrWhiteSpace($appVersion)) {
  Fail 'Could not read version from package.json.'
}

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

# Recreate clean staging tree
if (Test-Path -LiteralPath $OutputDir) {
  Remove-Item -LiteralPath $OutputDir -Recurse -Force
}
$RuntimeDir = Join-Path $OutputDir 'runtime'
$AppDir = Join-Path $OutputDir 'app'
$null = New-Item -ItemType Directory -Path $RuntimeDir -Force
$null = New-Item -ItemType Directory -Path $AppDir -Force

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
foreach ($scriptRel in @('supervisor.js', 'print-urls.js')) {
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
  entryPoints = [ordered]@{
    server = 'app/server.js'
    supervisor = 'app/scripts/supervisor.js'
    printUrls = 'app/scripts/print-urls.js'
  }
  packagedDirectories = @('server', 'backend', 'css', 'js', 'assets', 'scripts', 'node_modules')
  writablePathsNote = 'Phase 1 preserves existing app-relative defaults (Library/, data/, logs/, config.json). Phase 2/4 will relocate writable paths to %ProgramData%\MovieCatalog.'
  builtAtUtc = (Get-Date).ToUniversalTime().ToString('o')
}
$manifestJson = $manifest | ConvertTo-Json -Depth 6
Write-Utf8NoBom -Path (Join-Path $OutputDir 'manifest.json') -Content ($manifestJson + "`n")

# Write README-Windows.txt
$readmeLines = @(
  "MovieCatalog v$appVersion - Windows x64 Staged Package (Phase 1 Foundation)",
  "===========================================================================",
  "",
  "Layout:",
  "  runtime\node.exe      Bundled Node.js v$NodeVersion (Windows x64)",
  "  app\                  Application source, static assets, and production node_modules",
  "  manifest.json         Package metadata, checksum, and dependency status",
  "",
  "Manual execution (from the package root):",
  "  runtime\node.exe app\server.js",
  "  or with supervisor:",
  "  runtime\node.exe app\scripts\supervisor.js",
  "",
  "Optional environment overrides:",
  "  PORT=3000",
  "  LIBRARY_PATH=C:\Path\To\Library",
  "  DATA_DIR=C:\Path\To\Data",
  "",
  "Notes:",
  "  - This Phase 1 package foundation does not install a Windows Service,",
  "    System Tray companion, firewall rule, or Inno Setup installer.",
  "  - Do not deploy directly into Program Files without configuring external",
  "    LIBRARY_PATH and DATA_DIR; Phase 2/4 will migrate writable data and logs",
  "    under %ProgramData%\MovieCatalog."
)
Write-Utf8NoBom -Path (Join-Path $OutputDir 'README-Windows.txt') -Content (($readmeLines -join "`r`n") + "`r`n")

Write-Host "Prepared Windows x64 package at: $OutputDir"
Write-Host "Node runtime: v$NodeVersion (SHA-256: $actualNodeSha)"
Write-Host "sharp status: installed=$($sharpStatus.installed), functional=$($sharpStatus.functional), version=$($sharpStatus.version)"
