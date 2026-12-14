[CmdletBinding()]
param(
  [string]$PackageDir = '',
  [string]$ProgramDataRoot = '',
  [string]$LibraryPath = '',
  [string]$DataDir = '',
  [string]$LogDir = '',
  [string]$StopFile = '',
  [string]$ConfigPath = '',
  [string]$PipeName = 'MovieCatalogServicePipe',
  [int]$Port = 0,
  [string]$ExpectedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'service-common.ps1')

Assert-Administrator 'install-service.ps1'
$paths = Resolve-PackagePaths -PackageDir $PackageDir
$winSwSha = Assert-ValidWinSwBinary -ServiceExe $paths.ServiceExe -ExpectedSha256 $ExpectedWinSwSha256

$usersRoot = Join-Path $env:SystemDrive 'Users\'
if ($paths.PackageRoot.StartsWith($usersRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Warning "PackageRoot '$($paths.PackageRoot)' is inside a user profile directory. NT AUTHORITY\LocalService typically cannot traverse C:\Users\*; place packaged installs under '$env:ProgramFiles\MovieCatalog' or a root-level directory."
}

if ([string]::IsNullOrWhiteSpace($ProgramDataRoot)) {
  $ProgramDataRoot = Join-Path $env:ProgramData 'MovieCatalog'
} else {
  $ProgramDataRoot = [System.IO.Path]::GetFullPath($ProgramDataRoot)
}
if ([string]::IsNullOrWhiteSpace($LibraryPath)) { $LibraryPath = Join-Path $ProgramDataRoot 'Library' }
if ([string]::IsNullOrWhiteSpace($DataDir)) { $DataDir = Join-Path $ProgramDataRoot 'data' }
if ([string]::IsNullOrWhiteSpace($LogDir)) { $LogDir = Join-Path $ProgramDataRoot 'logs' }
if ([string]::IsNullOrWhiteSpace($StopFile)) { $StopFile = Join-Path $ProgramDataRoot 'run\stop.request' }
if ([string]::IsNullOrWhiteSpace($ConfigPath)) { $ConfigPath = Join-Path $ProgramDataRoot 'config.json' }
if ([string]::IsNullOrWhiteSpace($PipeName)) { $PipeName = 'MovieCatalogServicePipe' }

$runDir = Split-Path -Path $StopFile -Parent

# Create directories without overwriting any existing user data/config/library
foreach ($dir in @($ProgramDataRoot, $LibraryPath, $DataDir, $LogDir, $runDir)) {
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $dir -Force
  }
}

# Grant LocalService (*S-1-5-19) and BUILTIN\Users (*S-1-5-32-545) RX on packaged binaries
Grant-LocalServiceAcl -Path $paths.PackageRoot -Rights '(OI)(CI)(RX)' -Tree
Grant-BuiltinUsersAcl -Path $paths.PackageRoot -Rights '(OI)(CI)(RX)' -Tree

# Break inheritance from %ProgramData% (whose default ACL grants BUILTIN\Users Write/CreateFiles)
# and enforce narrow, explicit ACLs on ProgramData root and subdirectories (re-applied on upgrade/reinstall).
Set-HardenedAcl -Path $ProgramDataRoot -Grants @(
  '*S-1-5-18:(OI)(CI)(F)',
  '*S-1-5-32-544:(OI)(CI)(F)',
  '*S-1-5-19:(OI)(CI)(RX)',
  '*S-1-5-32-545:(RX)'
)

# Locked service data/run directories: SYSTEM + Administrators Full, LocalService Modify, ZERO BUILTIN\Users access
foreach ($lockedDir in @($DataDir, $runDir)) {
  Set-HardenedAcl -Path $lockedDir -Grants @(
    '*S-1-5-18:(OI)(CI)(F)',
    '*S-1-5-32-544:(OI)(CI)(F)',
    '*S-1-5-19:(OI)(CI)(M)'
  ) -RemoveUsersRecursive
  Grant-LocalServiceAcl -Path $lockedDir -Rights '(OI)(CI)(M)' -Tree
}

# Library directory: SYSTEM + Administrators Full, LocalService Modify, BUILTIN\Users Modify (inherited by subfolders/files)
# Applied on clean install AND upgrade/reinstall so normal Windows users (and TeraCopy/Add Movie) can write posters.
Set-HardenedAcl -Path $LibraryPath -Grants @(
  '*S-1-5-18:(OI)(CI)(F)',
  '*S-1-5-32-544:(OI)(CI)(F)',
  '*S-1-5-19:(OI)(CI)(M)',
  '*S-1-5-32-545:(OI)(CI)(M)'
)
Grant-LocalServiceAcl -Path $LibraryPath -Rights '(OI)(CI)(M)' -Tree
Grant-BuiltinUsersAcl -Path $LibraryPath -Rights '(OI)(CI)(M)' -Tree

# Logs directory: SYSTEM + Administrators Full, LocalService Modify, BUILTIN\Users Read & Execute ONLY (no write)
Set-HardenedAcl -Path $LogDir -Grants @(
  '*S-1-5-18:(OI)(CI)(F)',
  '*S-1-5-32-544:(OI)(CI)(F)',
  '*S-1-5-19:(OI)(CI)(M)',
  '*S-1-5-32-545:(OI)(CI)(RX)'
)
Grant-LocalServiceAcl -Path $LogDir -Rights '(OI)(CI)(M)' -Tree
Grant-BuiltinUsersAcl -Path $LogDir -Rights '(OI)(CI)(RX)' -Tree

# Optional config.json: SYSTEM + Administrators Full, LocalService Read, BUILTIN\Users Read ONLY (no write)
if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
  Set-HardenedAcl -Path $ConfigPath -Grants @(
    '*S-1-5-18:(F)',
    '*S-1-5-32-544:(F)',
    '*S-1-5-19:(R)',
    '*S-1-5-32-545:(R)'
  )
}

$esc = { param([string]$v) [System.Security.SecurityElement]::Escape($v) }
$portEnvLine = if ($Port -gt 0) {
  "`n  <env name=`"PORT`" value=`"$(& $esc ([string]$Port))`"/>"
} else {
  ''
}

$xmlContent = @"
<service>
  <id>MovieCatalogService</id>
  <name>MovieCatalog Service</name>
  <description>MovieCatalog offline LAN movie and game library server.</description>

  <executable>%BASE%\..\runtime\node.exe</executable>
  <startarguments>"%BASE%\..\app\server.js"</startarguments>
  <workingdirectory>%BASE%\..\app</workingdirectory>

  <serviceaccount>
    <domain>NT AUTHORITY</domain>
    <user>LocalService</user>
  </serviceaccount>

  <startmode>Automatic</startmode>

  <onfailure action="restart" delay="5 sec"/>
  <onfailure action="restart" delay="15 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <onfailure action="none"/>
  <resetfailure>1 hour</resetfailure>

  <stopexecutable>%BASE%\..\runtime\node.exe</stopexecutable>
  <stoparguments>"%BASE%\..\app\scripts\stop-service.js"</stoparguments>
  <stoptimeout>15 sec</stoptimeout>
  <waithint>15 sec</waithint>
  <sleeptime>1 sec</sleeptime>
  <stopparentprocessfirst>true</stopparentprocessfirst>

  <logpath>$(& $esc $LogDir)</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>5</keepFiles>
  </log>

  <env name="LIBRARY_PATH" value="$(& $esc $LibraryPath)"/>
  <env name="DATA_DIR" value="$(& $esc $DataDir)"/>
  <env name="LOG_DIR" value="$(& $esc $LogDir)"/>
  <env name="STOP_FILE" value="$(& $esc $StopFile)"/>
  <env name="CONFIG_PATH" value="$(& $esc $ConfigPath)"/>
  <env name="PIPE_NAME" value="$(& $esc $PipeName)"/>$portEnvLine
</service>
"@

Write-Utf8NoBom -Path $paths.ServiceXml -Content ($xmlContent + "`n")

$existing = Get-MovieCatalogServiceInfo
Assert-NoForeignServiceCollision -ServiceInfo $existing -ExpectedServiceExe $paths.ServiceExe

$action = 'already-installed'
if ($null -eq $existing) {
  $installRes = Invoke-NativeCommand -FilePath $paths.ServiceExe -Arguments @('install')
  if ($installRes.ExitCode -ne 0) {
    Fail "WinSW install failed (exit $($installRes.ExitCode)): $($installRes.Text)"
  }
  $action = 'installed'
}

$autoStartMode = Set-MovieCatalogServiceImmediateAutoStart -ServiceName $Script:MovieCatalogServiceId
$scmUsersAclAction = Set-MovieCatalogServiceControlPermissions -ServiceName $Script:MovieCatalogServiceId

$installedInfo = Get-MovieCatalogServiceInfo
if ($null -eq $installedInfo) {
  Fail "Service '$($Script:MovieCatalogServiceId)' did not appear in SCM after install."
}

$result = [ordered]@{
  ok = $true
  action = $action
  serviceName = $installedInfo.Name
  state = $installedInfo.State
  startMode = $installedInfo.StartMode
  autoStartMode = $autoStartMode
  account = $installedInfo.StartName
  packageDir = $paths.PackageRoot
  serviceExe = $paths.ServiceExe
  winSwSha256 = $winSwSha
  libraryPath = $LibraryPath
  dataDir = $DataDir
  logDir = $LogDir
  stopFile = $StopFile
  configPath = $ConfigPath
  pipeName = $PipeName
  scmUsersControlAcl = $scmUsersAclAction
}
Write-Output ($result | ConvertTo-Json -Depth 4)
