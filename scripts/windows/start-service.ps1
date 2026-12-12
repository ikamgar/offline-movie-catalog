[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [int]$StartTimeoutSec = 25,
  [string]$ExpectedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'service-common.ps1')

Assert-Administrator 'start-service.ps1'
$paths = Resolve-PackagePaths -PackageDir $PackageDir
$null = Assert-ValidWinSwBinary -ServiceExe $paths.ServiceExe -ExpectedSha256 $ExpectedWinSwSha256

$info = Get-MovieCatalogServiceInfo
if ($null -eq $info) {
  Fail "Service '$($Script:MovieCatalogServiceId)' is not installed. Run install-service.ps1 first."
}
Assert-NoForeignServiceCollision -ServiceInfo $info -ExpectedServiceExe $paths.ServiceExe

$action = 'started'
if ($info.State -eq 'Running') {
  $action = 'already-running'
} elseif ($info.State -eq 'StartPending') {
  $info = Wait-ServiceState -ExpectedState 'Running' -TimeoutSec $StartTimeoutSec
  $action = 'already-starting'
} else {
  $port = Resolve-ConfiguredPort -Paths $paths
  if (Test-TcpPortInUse -Port $port) {
    Fail "Cannot start $($Script:MovieCatalogServiceId): TCP port $port is already bound by another process (for example Start.bat). Stop the conflicting process and retry."
  }
  $startRes = Invoke-NativeCommand -FilePath $paths.ServiceExe -Arguments @('start')
  if ($startRes.ExitCode -ne 0) {
    Fail "WinSW start failed (exit $($startRes.ExitCode)): $($startRes.Text)"
  }
  $info = Wait-ServiceState -ExpectedState 'Running' -TimeoutSec $StartTimeoutSec
}

# Verify at least one package node.exe process is alive
$procDeadline = (Get-Date).AddSeconds(10)
$procs = @()
while ((Get-Date) -lt $procDeadline) {
  $procs = Get-PackageServerProcesses -PackageRoot $paths.PackageRoot
  if ($procs.Count -gt 0) { break }
  Start-Sleep -Milliseconds 200
}
if ($procs.Count -eq 0) {
  Fail "Service $($Script:MovieCatalogServiceId) reports Running in SCM, but no package node.exe process was detected under '$($paths.PackageRoot)'."
}

$result = [ordered]@{
  ok = $true
  action = $action
  serviceName = $info.Name
  state = $info.State
  account = $info.StartName
  servicePid = $info.ProcessId
  nodeProcessIds = @($procs | ForEach-Object { $_.ProcessId })
}
Write-Output ($result | ConvertTo-Json -Depth 4)
