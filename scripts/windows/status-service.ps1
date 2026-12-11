[CmdletBinding()]
param(
  [string]$PackageDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'service-common.ps1')

$resolvedRoot = if ([string]::IsNullOrWhiteSpace($PackageDir)) {
  Split-Path -Path $PSScriptRoot -Parent
} else {
  (Resolve-Path -LiteralPath $PackageDir).Path
}
$serviceXml = Join-Path $resolvedRoot 'service\MovieCatalogService.xml'
$xmlSettings = Read-ServiceXmlSettings -ServiceXmlPath $serviceXml

$info = Get-MovieCatalogServiceInfo
$procs = @()
try {
  $procs = Get-PackageServerProcesses -PackageRoot $resolvedRoot
} catch {
  $procs = @()
}

$status = [ordered]@{
  installed = ($null -ne $info)
  serviceName = $Script:MovieCatalogServiceId
  state = if ($null -ne $info) { $info.State } else { 'NotInstalled' }
  startMode = if ($null -ne $info) { $info.StartMode } else { $null }
  account = if ($null -ne $info) { $info.StartName } else { $null }
  servicePid = if ($null -ne $info) { $info.ProcessId } else { $null }
  pathName = if ($null -ne $info) { $info.PathName } else { $null }
  packageDir = $resolvedRoot
  nodeProcessCount = $procs.Count
  nodeProcessIds = @($procs | ForEach-Object { $_.ProcessId })
  libraryPath = $xmlSettings.LibraryPath
  dataDir = $xmlSettings.DataDir
  logDir = $xmlSettings.LogDir
  stopFile = $xmlSettings.StopFile
  configPath = $xmlSettings.ConfigPath
}

Write-Output ($status | ConvertTo-Json -Depth 4)
