[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [int]$StopTimeoutSec = 20
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'service-common.ps1')

Assert-Administrator 'uninstall-service.ps1'
$paths = Resolve-PackagePaths -PackageDir $PackageDir

$info = Get-MovieCatalogServiceInfo
if ($null -eq $info) {
  $result = [ordered]@{
    ok = $true
    action = 'already-uninstalled'
    serviceName = $Script:MovieCatalogServiceId
    userDataPreserved = $true
  }
  Write-Output ($result | ConvertTo-Json -Depth 4)
  exit 0
}

Assert-NoForeignServiceCollision -ServiceInfo $info -ExpectedServiceExe $paths.ServiceExe

if ($info.State -ne 'Stopped') {
  if ($info.State -ne 'StopPending') {
    $stopOut = @(& $paths.ServiceExe stopwait 2>&1)
    if ($LASTEXITCODE -ne 0) {
      $recheck = Get-MovieCatalogServiceInfo
      if ($null -ne $recheck -and $recheck.State -ne 'Stopped') {
        Fail "WinSW stopwait before uninstall failed (exit $LASTEXITCODE): $($stopOut -join "`n")"
      }
    }
  }
  $null = Wait-ServiceState -ExpectedState 'Stopped' -TimeoutSec $StopTimeoutSec
}

Wait-PackageServerExit -PackageRoot $paths.PackageRoot -TimeoutSec 10

$uninstallOut = @(& $paths.ServiceExe uninstall 2>&1)
if ($LASTEXITCODE -ne 0) {
  Fail "WinSW uninstall failed (exit $LASTEXITCODE): $($uninstallOut -join "`n")"
}

# Wait briefly for SCM deletion mark to settle
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline) {
  if ($null -eq (Get-MovieCatalogServiceInfo)) { break }
  Start-Sleep -Milliseconds 250
}
if ($null -ne (Get-MovieCatalogServiceInfo)) {
  Fail "Service '$($Script:MovieCatalogServiceId)' is still present in SCM after uninstall."
}

$result = [ordered]@{
  ok = $true
  action = 'uninstalled'
  serviceName = $Script:MovieCatalogServiceId
  userDataPreserved = $true
}
Write-Output ($result | ConvertTo-Json -Depth 4)
