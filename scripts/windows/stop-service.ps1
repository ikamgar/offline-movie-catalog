[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [int]$StopTimeoutSec = 20
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'service-common.ps1')

Assert-Administrator 'stop-service.ps1'
$paths = Resolve-PackagePaths -PackageDir $PackageDir

$info = Get-MovieCatalogServiceInfo
if ($null -eq $info) {
  Fail "Service '$($Script:MovieCatalogServiceId)' is not installed."
}
Assert-NoForeignServiceCollision -ServiceInfo $info -ExpectedServiceExe $paths.ServiceExe

$action = 'stopped'
if ($info.State -eq 'Stopped') {
  $action = 'already-stopped'
} elseif ($info.State -eq 'StopPending') {
  $info = Wait-ServiceState -ExpectedState 'Stopped' -TimeoutSec $StopTimeoutSec
  $action = 'already-stopping'
} else {
  $stopRes = Invoke-NativeCommand -FilePath $paths.ServiceExe -Arguments @('stopwait')
  if ($stopRes.ExitCode -ne 0) {
    # Fallback check in case service stopped concurrently between status query and stopwait
    $recheck = Get-MovieCatalogServiceInfo
    if ($null -eq $recheck -or $recheck.State -ne 'Stopped') {
      Fail "WinSW stopwait failed (exit $($stopRes.ExitCode)): $($stopRes.Text)"
    }
  }
  $info = Wait-ServiceState -ExpectedState 'Stopped' -TimeoutSec $StopTimeoutSec
}

Wait-PackageServerExit -PackageRoot $paths.PackageRoot -TimeoutSec 10

$result = [ordered]@{
  ok = $true
  action = $action
  serviceName = $info.Name
  state = $info.State
  remainingNodeProcesses = 0
}
Write-Output ($result | ConvertTo-Json -Depth 4)
