[CmdletBinding()]
param(
  [string]$RepoRoot = '',
  [string]$StageDir = '',
  [string]$OutputDir = '',
  [string]$OutputBaseFilename = 'MovieCatalog-Setup-x64',
  [string]$VersionOverride = '',
  [string]$InnoVersion = '6.4.3',
  [string]$InnoSha256 = 'f3c42116542c4cc57263c5ba6c4feabfc49fe771f2f98a79d2f7628b8762723b',
  [string]$InnoSetupExePath = '',
  [string]$IsccPath = '',
  [string]$ToolDir = ''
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

function Read-PeMachine([string]$ExePath) {
  $fs = [System.IO.File]::OpenRead($ExePath)
  $br = $null
  try {
    if ($fs.Length -lt 0x40) { Fail "Executable truncated: $ExePath" }
    $br = New-Object System.IO.BinaryReader($fs)
    if ($br.ReadUInt16() -ne 0x5A4D) { Fail "Not a valid PE executable (missing MZ): $ExePath" }
    $fs.Seek(0x3C, [System.IO.SeekOrigin]::Begin) | Out-Null
    $peOffset = $br.ReadInt32()
    if ($peOffset -lt 0 -or ($peOffset + 24) -gt $fs.Length) { Fail "Invalid PE offset in $ExePath" }
    $fs.Seek($peOffset, [System.IO.SeekOrigin]::Begin) | Out-Null
    if ($br.ReadUInt32() -ne 0x00004550) { Fail "Missing PE signature in $ExePath" }
    return [int]$br.ReadUInt16()
  } finally {
    if ($null -ne $br) { $br.Dispose() }
    $fs.Dispose()
  }
}

if ($env:OS -ne 'Windows_NT') {
  Fail 'build-installer.ps1 must run on Windows x64.'
}
if (-not [Environment]::Is64BitOperatingSystem) {
  Fail 'build-installer.ps1 requires 64-bit Windows (x64).'
}

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
  $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
} else {
  $RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
}

if ([string]::IsNullOrWhiteSpace($StageDir)) {
  $StageDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'MovieCatalog-Stage', 'MovieCatalog-Windows-x64')
}
if (-not (Test-Path -LiteralPath $StageDir -PathType Container)) {
  Fail "Staged package directory does not exist: $StageDir. Run prepare-package.ps1 first."
}
$StageDir = (Resolve-Path -LiteralPath $StageDir).Path

if ([string]::IsNullOrWhiteSpace($OutputDir)) {
  $OutputDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'MovieCatalog-Installer')
}
$OutputDir = [System.IO.Path]::GetFullPath($OutputDir)
if (-not (Test-Path -LiteralPath $OutputDir -PathType Container)) {
  $null = New-Item -ItemType Directory -Path $OutputDir -Force
}

$issPath = Join-Path $RepoRoot 'scripts\windows\MovieCatalog.iss'
if (-not (Test-Path -LiteralPath $issPath -PathType Leaf)) {
  Fail "Missing Inno Setup script: $issPath"
}

# Validate required staged package files before building installer
foreach ($rel in @(
  'manifest.json',
  'README-Windows.txt',
  'runtime\node.exe',
  'app\server.js',
  'app\package.json',
  'app\native\MovieCatalog.PipeHost.exe',
  'service\MovieCatalogService.exe',
  'service\MovieCatalogService.xml',
  'service\service-common.ps1',
  'service\install-service.ps1',
  'service\start-service.ps1',
  'service\stop-service.ps1',
  'service\uninstall-service.ps1',
  'service\manage-firewall.ps1',
  'service\installer-actions.ps1',
  'tray\MovieCatalog.Tray.exe',
  'tray\install-tray-startup.ps1',
  'tray\uninstall-tray-startup.ps1'
)) {
  $full = Join-Path $StageDir $rel
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Fail "Staged package is missing required file for installer build: $full"
  }
}

# Derive app version from package.json (single source of truth), allowing explicit override only for CI version-stamped upgrade testing
$pkgJson = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$repoVersion = [string]$pkgJson.version
if ([string]::IsNullOrWhiteSpace($repoVersion)) {
  Fail 'Could not read version from package.json.'
}
$appVersion = if (-not [string]::IsNullOrWhiteSpace($VersionOverride)) { $VersionOverride.Trim() } else { $repoVersion.Trim() }
if ($appVersion -notmatch '^\d+\.\d+\.\d+$') {
  Fail "AppVersion must be semantic Major.Minor.Patch (e.g. 6.0.1); got '$appVersion'."
}
$appVersionNumeric = "$appVersion.0"

# Acquire and verify pinned Inno Setup compiler (build-time only; end-user installer runs 100% offline)
$innoTag = 'is-' + ($InnoVersion -replace '\.', '_')
$innoSourceUrl = "https://github.com/jrsoftware/issrc/releases/download/$innoTag/innosetup-$InnoVersion.exe"

if ([string]::IsNullOrWhiteSpace($ToolDir)) {
  $ToolDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "MovieCatalog-Tools\inno-$InnoVersion")
}
$ToolDir = [System.IO.Path]::GetFullPath($ToolDir)

if ([string]::IsNullOrWhiteSpace($IsccPath)) {
  $installedIscc = Join-Path $ToolDir 'ISCC.exe'
  if (-not (Test-Path -LiteralPath $installedIscc -PathType Leaf)) {
    $null = New-Item -ItemType Directory -Path $ToolDir -Force
    $setupExe = if (-not [string]::IsNullOrWhiteSpace($InnoSetupExePath)) {
      if (-not (Test-Path -LiteralPath $InnoSetupExePath -PathType Leaf)) {
        Fail "Specified -InnoSetupExePath does not exist: $InnoSetupExePath"
      }
      (Resolve-Path -LiteralPath $InnoSetupExePath).Path
    } else {
      $dlPath = Join-Path ([System.IO.Path]::GetTempPath()) "innosetup-$InnoVersion.exe"
      $needDownload = $true
      if (Test-Path -LiteralPath $dlPath -PathType Leaf) {
        $existingHash = (Get-FileHash -LiteralPath $dlPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($existingHash -eq $InnoSha256.Trim().ToLowerInvariant()) {
          $needDownload = $false
        } else {
          Remove-Item -LiteralPath $dlPath -Force -ErrorAction SilentlyContinue
        }
      }
      if ($needDownload) {
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
        $downloaded = $false
        $lastErr = $null
        for ($attempt = 1; $attempt -le 3; $attempt++) {
          try {
            Invoke-WebRequest -Uri $innoSourceUrl -OutFile $dlPath -UseBasicParsing -TimeoutSec 180
            $downloaded = $true
            break
          } catch {
            $lastErr = $_
            if ($attempt -lt 3) { Start-Sleep -Seconds (2 * $attempt) }
          }
        }
        if (-not $downloaded) {
          Fail "Failed to download pinned Inno Setup $InnoVersion from $innoSourceUrl : $lastErr"
        }
      }
      $dlPath
    }

    $actualInnoSha = (Get-FileHash -LiteralPath $setupExe -Algorithm SHA256).Hash.ToLowerInvariant()
    $expectedInnoSha = $InnoSha256.Trim().ToLowerInvariant()
    if ($actualInnoSha -ne $expectedInnoSha) {
      Fail "SHA-256 mismatch for Inno Setup $InnoVersion ($setupExe). Expected: $expectedInnoSha, Actual: $actualInnoSha"
    }

    Write-Host "Installing pinned Inno Setup $InnoVersion (SHA-256 verified) into $ToolDir..."
    $innoInstallArgs = @(
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      '/CURRENTUSER',
      "/DIR=`"$ToolDir`""
    )
    $proc = Start-Process -FilePath $setupExe -ArgumentList $innoInstallArgs -Wait -PassThru -NoNewWindow
    if ($proc.ExitCode -ne 0) {
      Fail "Pinned Inno Setup $InnoVersion installation failed with exit code $($proc.ExitCode)."
    }
    if (-not (Test-Path -LiteralPath $installedIscc -PathType Leaf)) {
      Fail "ISCC.exe not found at '$installedIscc' after installing Inno Setup $InnoVersion."
    }
  }
  $IsccPath = $installedIscc
} else {
  if (-not (Test-Path -LiteralPath $IsccPath -PathType Leaf)) {
    Fail "Specified -IsccPath does not exist: $IsccPath"
  }
  $IsccPath = (Resolve-Path -LiteralPath $IsccPath).Path
}

# Compile installer
$outExe = Join-Path $OutputDir ($OutputBaseFilename + '.exe')
if (Test-Path -LiteralPath $outExe) {
  Remove-Item -LiteralPath $outExe -Force
}

$isccArgs = @(
  "/DAppVersion=$appVersion",
  "/DAppVersionNumeric=$appVersionNumeric",
  "/DStageDir=$StageDir",
  "/DOutputDir=$OutputDir",
  "/DOutputBaseFilename=$OutputBaseFilename",
  $issPath
)

Write-Host "Compiling MovieCatalog installer v$appVersion with ISCC ($IsccPath)..."
$isccOut = @(& $IsccPath @isccArgs 2>&1)
if ($LASTEXITCODE -ne 0) {
  Fail "ISCC.exe failed (exit $LASTEXITCODE):`n$($isccOut -join "`n")"
}

if (-not (Test-Path -LiteralPath $outExe -PathType Leaf)) {
  Fail "Expected installer EXE was not produced at: $outExe"
}

$exeItem = Get-Item -LiteralPath $outExe
if ($exeItem.Length -lt 10485760) {
  Fail "Produced installer EXE is unexpectedly small ($($exeItem.Length) bytes): $outExe"
}

$peMachine = Read-PeMachine -ExePath $outExe
# Inno Setup bootstrap stub is a 32-bit PE launcher (0x014C) that enforces x64os and installs in 64-bit mode;
# accept valid Windows PE machines (0x014C or 0x8664) and verify FileVersion metadata matches.
if ($peMachine -ne 0x014C -and $peMachine -ne 0x8664) {
  Fail ("Produced installer EXE has unexpected PE machine type 0x{0:X4}: $outExe" -f $peMachine)
}

$verInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($outExe)
if ([string]::IsNullOrWhiteSpace($verInfo.FileVersion) -or (-not $verInfo.FileVersion.StartsWith($appVersion))) {
  Fail "Installer EXE FileVersion mismatch: expected prefix '$appVersion', got '$($verInfo.FileVersion)'."
}

$installerSha = (Get-FileHash -LiteralPath $outExe -Algorithm SHA256).Hash.ToLowerInvariant()
$shaFile = "$outExe.sha256"
Write-Utf8NoBom -Path $shaFile -Content "$installerSha  $($exeItem.Name)`n"

$summary = [ordered]@{
  ok = $true
  installerPath = $outExe
  sha256File = $shaFile
  sha256 = $installerSha
  sizeBytes = [long]$exeItem.Length
  sizeMB = [Math]::Round($exeItem.Length / 1MB, 2)
  appVersion = $appVersion
  fileVersion = $verInfo.FileVersion
  productName = $verInfo.ProductName
  peMachineHex = ('0x{0:X4}' -f $peMachine)
  innoVersion = $InnoVersion
  innoSourceUrl = $innoSourceUrl
  innoSha256 = $InnoSha256.Trim().ToLowerInvariant()
  isVersionStampedTestBuild = (-not [string]::IsNullOrWhiteSpace($VersionOverride))
}

Write-Output ($summary | ConvertTo-Json -Depth 4)
