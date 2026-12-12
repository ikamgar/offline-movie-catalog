Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($PSVersionTable.PSVersion.Major -lt 6 -and $env:OS -eq 'Windows_NT') {
  $winPsModules = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
  $pfPsModules = Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'
  $cleanModulePaths = @($winPsModules, $pfPsModules) | Where-Object { Test-Path -LiteralPath $_ -PathType Container }
  if ($cleanModulePaths.Count -gt 0) {
    $env:PSModulePath = ($cleanModulePaths -join ';')
  }
  Import-Module -Name Microsoft.PowerShell.Utility -ErrorAction SilentlyContinue
  Import-Module -Name CimCmdlets -ErrorAction SilentlyContinue
}

$Script:MovieCatalogServiceId = 'MovieCatalogService'
$Script:PinnedWinSwVersion = '2.14.2'
$Script:PinnedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448'
$Script:PinnedWinSwDownloadUrl = 'https://github.com/winsw/winsw/releases/download/v2.14.2/WinSW-x64.exe'

function Fail([string]$Message) {
  Write-Error $Message
  exit 1
}

function Write-Utf8NoBom([string]$Path, [string]$Content) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Invoke-NativeCommand([string]$FilePath, [string[]]$Arguments = @()) {
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $global:LASTEXITCODE = 0
    $rawOut = @(& $FilePath @Arguments 2>&1 | ForEach-Object { [string]$_ })
    $exitCode = [int]$LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  return [ordered]@{
    ExitCode = $exitCode
    Output = $rawOut
    Text = ($rawOut -join "`n").Trim()
  }
}

function Test-IsAdministrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-Administrator([string]$ActionName) {
  if ($env:OS -ne 'Windows_NT') {
    Fail "$ActionName requires Windows."
  }
  if (-not (Test-IsAdministrator)) {
    Fail "$ActionName requires an elevated Administrator PowerShell session."
  }
}

function Resolve-PackagePaths([string]$PackageDir) {
  if ([string]::IsNullOrWhiteSpace($PackageDir)) {
    $candidate = Split-Path -Path $PSScriptRoot -Parent
    $PackageDir = $candidate
  }
  if (-not (Test-Path -LiteralPath $PackageDir -PathType Container)) {
    Fail "Package directory does not exist: $PackageDir"
  }
  $root = (Resolve-Path -LiteralPath $PackageDir).Path
  $serviceDir = Join-Path $root 'service'
  $runtimeNode = Join-Path $root 'runtime\node.exe'
  $appDir = Join-Path $root 'app'
  $serverJs = Join-Path $appDir 'server.js'
  $stopHelperJs = Join-Path $appDir 'scripts\stop-service.js'
  $serviceExe = Join-Path $serviceDir 'MovieCatalogService.exe'
  $serviceXml = Join-Path $serviceDir 'MovieCatalogService.xml'
  $serviceLicense = Join-Path $serviceDir 'WinSW-LICENSE.txt'

  foreach ($req in @($runtimeNode, $serverJs, $stopHelperJs, $serviceExe, $serviceXml, $serviceLicense)) {
    if (-not (Test-Path -LiteralPath $req -PathType Leaf)) {
      Fail "Invalid MovieCatalog Windows package ($root): missing required file $req"
    }
  }

  return [ordered]@{
    PackageRoot = $root
    ServiceDir = $serviceDir
    ServiceExe = $serviceExe
    ServiceXml = $serviceXml
    ServiceLicense = $serviceLicense
    RuntimeNode = $runtimeNode
    AppDir = $appDir
    ServerJs = $serverJs
    StopHelperJs = $stopHelperJs
  }
}

function Get-FileSha256Lower([string]$FilePath) {
  if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
    Fail "File not found for SHA-256 computation: $FilePath"
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $fs = [System.IO.File]::OpenRead($FilePath)
  try {
    $hashBytes = $sha.ComputeHash($fs)
    return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
  } finally {
    $fs.Dispose()
    $sha.Dispose()
  }
}

function Assert-ValidWinSwBinary([string]$ServiceExe, [string]$ExpectedSha256 = $Script:PinnedWinSwSha256) {
  if (-not (Test-Path -LiteralPath $ServiceExe -PathType Leaf)) {
    Fail "Missing WinSW executable: $ServiceExe"
  }
  $actualSha = Get-FileSha256Lower -FilePath $ServiceExe
  $expected = $ExpectedSha256.Trim().ToLowerInvariant()
  if ($actualSha -ne $expected) {
    Fail "WinSW SHA-256 mismatch for $ServiceExe. Expected: $expected, Actual: $actualSha"
  }
  return $actualSha
}

function Extract-ServiceExecutablePath([string]$PathName) {
  if ([string]::IsNullOrWhiteSpace($PathName)) { return '' }
  $trimmed = $PathName.Trim()
  if ($trimmed.StartsWith('"')) {
    $endQuote = $trimmed.IndexOf('"', 1)
    if ($endQuote -gt 1) {
      return $trimmed.Substring(1, $endQuote - 1)
    }
  }
  if ($trimmed -match '(?i)^(.+?\.exe)(?:\s|$)') {
    return $Matches[1]
  }
  $spaceIdx = $trimmed.IndexOf(' ')
  if ($spaceIdx -gt 0) {
    return $trimmed.Substring(0, $spaceIdx)
  }
  return $trimmed
}

function Get-MovieCatalogServiceInfo {
  $svc = Get-CimInstance -ClassName Win32_Service -Filter "Name='$($Script:MovieCatalogServiceId)'" -ErrorAction SilentlyContinue
  if ($null -eq $svc) { return $null }
  return [ordered]@{
    Name = [string]$svc.Name
    DisplayName = [string]$svc.DisplayName
    State = [string]$svc.State
    StartMode = [string]$svc.StartMode
    StartName = [string]$svc.StartName
    PathName = [string]$svc.PathName
    ExecutablePath = Extract-ServiceExecutablePath ([string]$svc.PathName)
    ProcessId = [int]$svc.ProcessId
  }
}

function Assert-NoForeignServiceCollision($ServiceInfo, [string]$ExpectedServiceExe) {
  if ($null -eq $ServiceInfo) { return }
  $actualExe = $ServiceInfo.ExecutablePath
  if ([string]::IsNullOrWhiteSpace($actualExe)) {
    Fail "Existing service '$($Script:MovieCatalogServiceId)' has an empty PathName ('$($ServiceInfo.PathName)'). Uninstall or inspect it manually before continuing."
  }
  $normActual = [System.IO.Path]::GetFullPath($actualExe).TrimEnd('\')
  $normExpected = [System.IO.Path]::GetFullPath($ExpectedServiceExe).TrimEnd('\')
  if (-not $normActual.Equals($normExpected, [System.StringComparison]::OrdinalIgnoreCase)) {
    Fail "Service name collision: '$($Script:MovieCatalogServiceId)' is already registered to '$normActual' instead of '$normExpected'. Uninstall the existing service first before proceeding."
  }
}

function Get-PackageServerProcesses([string]$PackageRoot) {
  $normRoot = [System.IO.Path]::GetFullPath($PackageRoot).TrimEnd('\')
  $expectedNode = [System.IO.Path]::GetFullPath((Join-Path $normRoot 'runtime\node.exe'))
  $expectedApp = [System.IO.Path]::GetFullPath((Join-Path $normRoot 'app'))

  $matches = @()
  $procs = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)
  foreach ($p in $procs) {
    $exe = [string]$p.ExecutablePath
    $cmd = [string]$p.CommandLine
    $exeMatch = (-not [string]::IsNullOrWhiteSpace($exe)) -and
      ([System.IO.Path]::GetFullPath($exe).Equals($expectedNode, [System.StringComparison]::OrdinalIgnoreCase))
    $cmdMatch = (-not [string]::IsNullOrWhiteSpace($cmd)) -and
      ($cmd.IndexOf($expectedApp, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
    if ($exeMatch -or $cmdMatch) {
      $matches += [ordered]@{
        ProcessId = [int]$p.ProcessId
        ParentProcessId = [int]$p.ParentProcessId
        ExecutablePath = $exe
        CommandLine = $cmd
      }
    }
  }
  return ,$matches
}

function Wait-ServiceState([string]$ExpectedState, [int]$TimeoutSec = 25) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $info = Get-MovieCatalogServiceInfo
    if ($null -ne $info -and $info.State -eq $ExpectedState) {
      return $info
    }
    Start-Sleep -Milliseconds 300
  }
  $last = Get-MovieCatalogServiceInfo
  $lastState = if ($null -eq $last) { '<missing>' } else { $last.State }
  Fail "Timed out after ${TimeoutSec}s waiting for $($Script:MovieCatalogServiceId) to reach state '$ExpectedState' (current: '$lastState')."
}

function Wait-PackageServerExit([string]$PackageRoot, [int]$TimeoutSec = 10) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $procs = Get-PackageServerProcesses -PackageRoot $PackageRoot
    if ($procs.Count -eq 0) {
      return
    }
    Start-Sleep -Milliseconds 250
  }
  $remaining = Get-PackageServerProcesses -PackageRoot $PackageRoot
  $pids = ($remaining | ForEach-Object { $_.ProcessId }) -join ', '
  Fail "Timed out after ${TimeoutSec}s waiting for package node.exe processes to exit (remaining PIDs: $pids)."
}

function Read-ServiceXmlSettings([string]$ServiceXmlPath) {
  $result = [ordered]@{
    LibraryPath = ''
    DataDir = ''
    LogDir = ''
    StopFile = ''
    ConfigPath = ''
    PipeName = ''
    Port = ''
  }
  if (-not (Test-Path -LiteralPath $ServiceXmlPath -PathType Leaf)) {
    return $result
  }
  try {
    [xml]$doc = Get-Content -LiteralPath $ServiceXmlPath -Raw -Encoding UTF8
    if ($doc.service -and $doc.service.logpath) {
      $result.LogDir = [Environment]::ExpandEnvironmentVariables([string]$doc.service.logpath)
    }
    foreach ($envNode in @($doc.service.env)) {
      if ($null -eq $envNode) { continue }
      $val = [Environment]::ExpandEnvironmentVariables([string]$envNode.value)
      switch ([string]$envNode.name) {
        'LIBRARY_PATH' { $result.LibraryPath = $val }
        'DATA_DIR' { $result.DataDir = $val }
        'LOG_DIR' { $result.LogDir = $val }
        'STOP_FILE' { $result.StopFile = $val }
        'CONFIG_PATH' { $result.ConfigPath = $val }
        'PIPE_NAME' { $result.PipeName = $val }
        'PORT' { $result.Port = $val }
      }
    }
  } catch {
    # Leave defaults if XML cannot be parsed
  }
  return $result
}

function Resolve-ConfiguredPort($Paths) {
  $xmlSettings = Read-ServiceXmlSettings -ServiceXmlPath $Paths.ServiceXml
  $prevPort = $env:PORT
  $prevCfg = $env:CONFIG_PATH
  try {
    if (-not [string]::IsNullOrWhiteSpace($xmlSettings.Port)) {
      $env:PORT = $xmlSettings.Port
    } else {
      Remove-Item Env:PORT -ErrorAction SilentlyContinue
    }
    if (-not [string]::IsNullOrWhiteSpace($xmlSettings.ConfigPath)) {
      $env:CONFIG_PATH = $xmlSettings.ConfigPath
    }
    Push-Location $Paths.AppDir
    try {
      $raw = (& $Paths.RuntimeNode 'scripts\print-urls.js' '--port-only').Trim()
      $parsed = 0
      if ($LASTEXITCODE -eq 0 -and [int]::TryParse($raw, [ref]$parsed) -and $parsed -ge 1 -and $parsed -le 65535) {
        return $parsed
      }
    } finally {
      Pop-Location
    }
  } finally {
    if ($null -ne $prevPort) { $env:PORT = $prevPort } else { Remove-Item Env:PORT -ErrorAction SilentlyContinue }
    if ($null -ne $prevCfg) { $env:CONFIG_PATH = $prevCfg } else { Remove-Item Env:CONFIG_PATH -ErrorAction SilentlyContinue }
  }
  return 3000
}

function Test-TcpPortInUse([int]$Port) {
  foreach ($hostAddr in @('127.0.0.1', '::1')) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
      $iar = $client.BeginConnect($hostAddr, $Port, $null, $null)
      $connected = $iar.AsyncWaitHandle.WaitOne(250, $false)
      if ($connected -and $client.Connected) {
        $client.EndConnect($iar)
        return $true
      }
    } catch {
      # Not listening on this address
    } finally {
      $client.Dispose()
    }
  }
  return $false
}

function Grant-LocalServiceAcl([string]$Path, [string]$Rights, [switch]$Tree) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $icaclsArgs = @($Path, '/grant', "*S-1-5-19:$Rights", '/C')
  if ($Tree) { $icaclsArgs += '/T' }
  $res = Invoke-NativeCommand -FilePath 'icacls' -Arguments $icaclsArgs
  if ($res.ExitCode -ne 0) {
    Fail "Failed to apply ACL '*S-1-5-19:$Rights' on '$Path': $($res.Text)"
  }
}

function Grant-BuiltinUsersAcl([string]$Path, [string]$Rights, [switch]$Tree) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $icaclsArgs = @($Path, '/grant', "*S-1-5-32-545:$Rights", '/C')
  if ($Tree) { $icaclsArgs += '/T' }
  $res = Invoke-NativeCommand -FilePath 'icacls' -Arguments $icaclsArgs
  if ($res.ExitCode -ne 0) {
    Fail "Failed to apply ACL '*S-1-5-32-545:$Rights' on '$Path': $($res.Text)"
  }
}

function Set-HardenedAcl([string]$Path, [string[]]$Grants, [switch]$RemoveUsersRecursive) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $icaclsArgs = @($Path, '/inheritance:r')
  foreach ($grant in $Grants) {
    $icaclsArgs += '/grant:r'
    $icaclsArgs += $grant
  }
  $icaclsArgs += '/C'
  $res = Invoke-NativeCommand -FilePath 'icacls' -Arguments $icaclsArgs
  if ($res.ExitCode -ne 0) {
    Fail "Failed to apply hardened ACL on '$Path': $($res.Text)"
  }
  if ($RemoveUsersRecursive) {
    $rmRes = Invoke-NativeCommand -FilePath 'icacls' -Arguments @($Path, '/remove:g', '*S-1-5-32-545', '/T', '/C')
    if ($rmRes.ExitCode -ne 0) {
      Fail "Failed to remove inherited/explicit BUILTIN\Users ACEs under '$Path': $($rmRes.Text)"
    }
  }
}

function Set-MovieCatalogServiceControlPermissions([string]$ServiceName = $Script:MovieCatalogServiceId) {
  # Narrowly grants BUILTIN\Users (BU) Query/Start/Stop/Interrogate/ReadControl ONLY on MovieCatalogService.
  # Explicitly excludes DC (change config), WD (write DAC), WO (write owner), SD (delete), and GA (generic all).
  $targetAce = '(A;;CCLCSWRPWPLOCRRC;;;BU)'
  $sdRes = Invoke-NativeCommand -FilePath 'sc.exe' -Arguments @('sdshow', $ServiceName)
  if ($sdRes.ExitCode -ne 0) {
    Fail "sc.exe sdshow '$ServiceName' failed: $($sdRes.Text)"
  }
  $currentSddl = ($sdRes.Output -join '').Trim()
  if (-not $currentSddl.StartsWith('D:', [System.StringComparison]::Ordinal)) {
    Fail "Unexpected SDDL format from sc.exe sdshow '$ServiceName': $currentSddl"
  }

  $saclIdx = $currentSddl.IndexOf('S:', [System.StringComparison]::Ordinal)
  $daclPart = if ($saclIdx -ge 0) { $currentSddl.Substring(0, $saclIdx) } else { $currentSddl }
  $saclPart = if ($saclIdx -ge 0) { $currentSddl.Substring($saclIdx) } else { '' }

  if ($daclPart.IndexOf($targetAce, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
    return 'already-present'
  }

  $updatedSddl = $daclPart + $targetAce + $saclPart
  $setRes = Invoke-NativeCommand -FilePath 'sc.exe' -Arguments @('sdset', $ServiceName, $updatedSddl)
  if ($setRes.ExitCode -ne 0) {
    Fail "sc.exe sdset '$ServiceName' failed: $($setRes.Text)"
  }

  $verifyRes = Invoke-NativeCommand -FilePath 'sc.exe' -Arguments @('sdshow', $ServiceName)
  $verifySddl = ($verifyRes.Output -join '').Trim()
  if ($verifySddl.IndexOf($targetAce, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Fail "SDDL verification failed for '$ServiceName'. Actual SDDL: $verifySddl"
  }
  return 'applied'
}

function Set-MovieCatalogServiceImmediateAutoStart([string]$ServiceName = $Script:MovieCatalogServiceId) {
  # Explicitly set SCM start type to immediate Automatic (non-delayed) so upgrades/reinstalls
  # clear any pre-existing DelayedAutostart flag (e.g. from WinSW <delayedAutoStart> quirk).
  $cfgRes = Invoke-NativeCommand -FilePath 'sc.exe' -Arguments @('config', $ServiceName, 'start=', 'auto')
  if ($cfgRes.ExitCode -ne 0) {
    Fail "sc.exe config '$ServiceName' start= auto failed (exit $($cfgRes.ExitCode)): $($cfgRes.Text)"
  }

  $regPath = "HKLM:\SYSTEM\CurrentControlSet\Services\$ServiceName"
  if (Test-Path -LiteralPath $regPath) {
    $regItem = Get-ItemProperty -LiteralPath $regPath -ErrorAction SilentlyContinue
    if ($null -ne $regItem -and $regItem.PSObject.Properties.Match('DelayedAutostart').Count -gt 0 -and [int]$regItem.DelayedAutostart -ne 0) {
      Set-ItemProperty -LiteralPath $regPath -Name 'DelayedAutostart' -Value 0 -Type DWord -Force
    }
  }

  $qcRes = Invoke-NativeCommand -FilePath 'sc.exe' -Arguments @('qc', $ServiceName)
  $qcText = ($qcRes.Output -join "`n")
  if ($qcRes.ExitCode -ne 0 -or ($qcText -notmatch 'AUTO_START') -or ($qcText -match 'DELAYED')) {
    Fail "Failed to verify immediate AUTO_START (non-delayed) for '$ServiceName': $qcText"
  }
  return 'immediate-auto'
}
