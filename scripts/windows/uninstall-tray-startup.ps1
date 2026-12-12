[CmdletBinding()]
param(
  [string]$RegistryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
  [string]$ValueName = 'MovieCatalogTray'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
  Write-Error 'uninstall-tray-startup.ps1 requires Windows.'
  exit 1
}

$action = 'already-absent'
if (Test-Path -LiteralPath $RegistryPath) {
  $prop = Get-ItemProperty -Path $RegistryPath -Name $ValueName -ErrorAction SilentlyContinue
  if ($null -ne $prop -and $prop.PSObject.Properties.Match($ValueName).Count -gt 0) {
    Remove-ItemProperty -Path $RegistryPath -Name $ValueName -ErrorAction Stop
    $action = 'removed'
  }
}

$result = [ordered]@{
  ok = $true
  action = $action
  registryPath = $RegistryPath
  valueName = $ValueName
}
Write-Output ($result | ConvertTo-Json -Depth 4)
