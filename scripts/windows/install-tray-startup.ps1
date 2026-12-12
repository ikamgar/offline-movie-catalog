[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [string]$RegistryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
  [string]$ValueName = 'MovieCatalogTray'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
  Write-Error 'install-tray-startup.ps1 requires Windows.'
  exit 1
}

if ($PSVersionTable.PSVersion.Major -lt 6) {
  $winPsModules = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
  $pfPsModules = Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'
  $cleanModulePaths = @($winPsModules, $pfPsModules) | Where-Object { Test-Path -LiteralPath $_ -PathType Container }
  if ($cleanModulePaths.Count -gt 0) {
    $env:PSModulePath = ($cleanModulePaths -join ';')
  }
  Import-Module -Name Microsoft.PowerShell.Utility -ErrorAction SilentlyContinue
}

if ([string]::IsNullOrWhiteSpace($PackageDir)) {
  $trayExe = Join-Path $PSScriptRoot 'MovieCatalog.Tray.exe'
  if (-not (Test-Path -LiteralPath $trayExe -PathType Leaf)) {
    $parent = Split-Path -Path $PSScriptRoot -Parent
    $trayExe = Join-Path $parent 'tray\MovieCatalog.Tray.exe'
  }
} else {
  $trayExe = Join-Path (Resolve-Path -LiteralPath $PackageDir).Path 'tray\MovieCatalog.Tray.exe'
}

if (-not (Test-Path -LiteralPath $trayExe -PathType Leaf)) {
  Write-Error "MovieCatalog.Tray.exe not found at: $trayExe"
  exit 1
}
$trayExe = (Resolve-Path -LiteralPath $trayExe).Path

if (-not (Test-Path -LiteralPath $RegistryPath)) {
  $null = New-Item -Path $RegistryPath -Force
}

$commandValue = "`"$trayExe`""
$existingProp = Get-ItemProperty -Path $RegistryPath -Name $ValueName -ErrorAction SilentlyContinue
$hasExisting = ($null -ne $existingProp) -and ($existingProp.PSObject.Properties.Match($ValueName).Count -gt 0)
$existing = if ($hasExisting) { [string]$existingProp.$ValueName } else { '' }
$action = if ($existing -eq $commandValue) { 'already-installed' } else { 'installed' }

Set-ItemProperty -Path $RegistryPath -Name $ValueName -Value $commandValue -Type String

$result = [ordered]@{
  ok = $true
  action = $action
  registryPath = $RegistryPath
  valueName = $ValueName
  trayExe = $trayExe
  command = $commandValue
}
Write-Output ($result | ConvertTo-Json -Depth 4)
