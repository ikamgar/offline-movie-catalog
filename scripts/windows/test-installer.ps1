[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerExe,
  [Parameter(Mandatory = $true)]
  [string]$StageDir,
  [string]$RepoRoot = '',
  [string]$ExpectedVersion = '',
  [string]$PreviousTestVersion = '6.0.0',
  [string]$FirewallRuleName = 'MovieCatalog-Private-LAN',
  [string]$ExpectedWinSwSha256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448',
  [string]$InnoVersion = '6.4.3',
  [string]$InnoSha256 = 'f3c42116542c4cc57263c5ba6c4feabfc49fe771f2f98a79d2f7628b8762723b',
  [string]$ToolDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Script:AppId = '{B7E4F3D2-8A19-4C6E-9F52-3D4A7C8E1B20}'
$Script:UninstallRegPath = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$($Script:AppId)_is1"
$Script:HkcuRunPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$Script:HkcuValueName = 'MovieCatalogTray'
$Script:InstallDir = Join-Path $env:ProgramFiles 'MovieCatalog'
$Script:ProgramDataDir = Join-Path $env:ProgramData 'MovieCatalog'
$Script:LogScratchDir = Join-Path ([System.IO.Path]::GetTempPath()) ('mc-installer-ci-' + [System.Guid]::NewGuid().ToString('N'))

function Fail([string]$Message) {
  Write-Error $Message
  exit 1
}

if ($env:OS -ne 'Windows_NT') {
  Fail 'test-installer.ps1 must run on Windows x64.'
}
if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
  $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
} else {
  $RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
}
if (-not (Test-Path -LiteralPath $InstallerExe -PathType Leaf)) {
  Fail "Installer EXE not found: $InstallerExe"
}
$InstallerExe = (Resolve-Path -LiteralPath $InstallerExe).Path
if (-not (Test-Path -LiteralPath $StageDir -PathType Container)) {
  Fail "StageDir not found: $StageDir"
}
$StageDir = (Resolve-Path -LiteralPath $StageDir).Path

if ([string]::IsNullOrWhiteSpace($ExpectedVersion)) {
  $pkg = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $ExpectedVersion = ([string]$pkg.version).Trim()
}
if ([string]::IsNullOrWhiteSpace($ExpectedVersion)) {
  Fail 'Could not determine ExpectedVersion.'
}

$null = New-Item -ItemType Directory -Path $Script:LogScratchDir -Force

function Dump-InstallerDiagnostics([string]$Reason) {
  Write-Host "=== INSTALLER DIAGNOSTICS ($Reason) ==="
  try {
    $svc = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
    if ($null -eq $svc) {
      Write-Host '--- Service Status: MovieCatalogService NOT INSTALLED ---'
    } else {
      Write-Host "--- Service Status: Name=$($svc.Name) State=$($svc.State) StartMode=$($svc.StartMode) PID=$($svc.ProcessId) Account=$($svc.StartName) PathName=$($svc.PathName) ---"
    }
  } catch {
    Write-Host "--- Service Status: query failed ($($_.Exception.Message)) ---"
  }
  $svcLogsDir = Join-Path $Script:ProgramDataDir 'logs'
  $priorityLogs = @('post-install.log', 'pre-install.log', 'uninstall.log')
  if (Test-Path -LiteralPath $svcLogsDir -PathType Container) {
    foreach ($pname in $priorityLogs) {
      $pfull = Join-Path $svcLogsDir $pname
      if (Test-Path -LiteralPath $pfull -PathType Leaf) {
        Write-Host "--- ProgramData/logs/$pname (tail 120) ---"
        try {
          (Get-Content -LiteralPath $pfull -Tail 120 -ErrorAction SilentlyContinue) | ForEach-Object { Write-Host $_ }
        } catch { }
      }
    }
    foreach ($sf in @(Get-ChildItem -LiteralPath $svcLogsDir -Filter '*.log' -File -ErrorAction SilentlyContinue | Where-Object { $priorityLogs -notcontains $_.Name } | Sort-Object LastWriteTime -Descending)) {
      Write-Host "--- ProgramData/logs/$($sf.Name) (tail 60) ---"
      try {
        (Get-Content -LiteralPath $sf.FullName -Tail 60 -ErrorAction SilentlyContinue) | ForEach-Object { Write-Host $_ }
      } catch { }
    }
  } else {
    Write-Host "--- ProgramData/logs directory does not exist ($svcLogsDir) ---"
  }
  if (Test-Path -LiteralPath $Script:LogScratchDir -PathType Container) {
    foreach ($lf in @(Get-ChildItem -LiteralPath $Script:LogScratchDir -Filter '*.log' -File -ErrorAction SilentlyContinue)) {
      Write-Host "--- $($lf.Name) (tail 80) ---"
      try {
        (Get-Content -LiteralPath $lf.FullName -Tail 80 -ErrorAction SilentlyContinue) | ForEach-Object { Write-Host $_ }
      } catch { }
    }
  }
  Write-Host '=== END INSTALLER DIAGNOSTICS ==='
}

function Invoke-SilentExecutable([string]$ExePath, [string]$LogName, [int]$TimeoutSec = 180) {
  $logPath = Join-Path $Script:LogScratchDir $LogName
  $args = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=$logPath")
  $proc = Start-Process -FilePath $ExePath -ArgumentList $args -PassThru -NoNewWindow
  if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
    try { $proc.Kill() } catch { }
    Dump-InstallerDiagnostics "Timeout running $ExePath"
    Fail "Timed out after ${TimeoutSec}s waiting for '$ExePath' ($($args -join ' '))."
  }
  return [ordered]@{
    exitCode = [int]$proc.ExitCode
    logPath = $logPath
  }
}

function Wait-DirectoryRemoved([string]$DirPath, [int]$TimeoutSec = 15) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    if (-not (Test-Path -LiteralPath $DirPath)) {
      return $true
    }
    $items = @(Get-ChildItem -LiteralPath $DirPath -Recurse -Force -ErrorAction SilentlyContinue)
    if ($items.Count -eq 0) {
      return $true
    }
    Start-Sleep -Milliseconds 250
  }
  return (-not (Test-Path -LiteralPath $DirPath))
}

function Invoke-TrayVerifyStartup([string]$TrayExePath) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $TrayExePath
  $psi.Arguments = '--verify-startup'
  $psi.WorkingDirectory = Split-Path -Path $TrayExePath -Parent
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    if (-not $proc.Start()) {
      Fail "Failed to launch $TrayExePath --verify-startup"
    }
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit(20000)) {
      try { $proc.Kill() } catch { }
      Fail "Timed out waiting for $TrayExePath --verify-startup"
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    $code = $proc.ExitCode
  } finally {
    $proc.Dispose()
  }

  if ($code -ne 0) {
    Fail "Installed Tray --verify-startup exited $code. Stdout='$stdout' Stderr='$stderr'"
  }
  $lines = @(([string]$stdout) -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($lines.Count -eq 0) {
    Fail "Installed Tray --verify-startup produced empty stdout. Stderr='$stderr'"
  }
  $lastLine = ([string]$lines[$lines.Count - 1]).Trim()
  return ($lastLine | ConvertFrom-Json)
}

function Assert-FirewallSinglePrivateRule([int]$ExpectedPort, [string]$Context) {
  $rules = @(Get-NetFirewallRule -DisplayName $FirewallRuleName -ErrorAction SilentlyContinue)
  if ($rules.Count -ne 1) {
    Fail "[$Context] Expected exactly 1 firewall rule '$FirewallRuleName', found $($rules.Count)."
  }
  $rule = $rules[0]
  $pf = $rule | Get-NetFirewallPortFilter -ErrorAction Stop
  if ([string]$rule.Direction -ne 'Inbound' -or
      [string]$rule.Action -ne 'Allow' -or
      [string]$rule.Enabled -ne 'True' -or
      [string]$rule.Profile -ne 'Private' -or
      [string]$pf.Protocol -ne 'TCP' -or
      [string]$pf.LocalPort -ne [string]$ExpectedPort) {
    Fail "[$Context] Firewall rule '$FirewallRuleName' mismatch: Dir=$($rule.Direction), Action=$($rule.Action), Enabled=$($rule.Enabled), Profile=$($rule.Profile), Proto=$($pf.Protocol), Port=$($pf.LocalPort) (expected Inbound/Allow/True/Private/TCP/$ExpectedPort)."
  }
}

function Assert-NoFirewallRule([string]$Context) {
  $rules = @(Get-NetFirewallRule -DisplayName $FirewallRuleName -ErrorAction SilentlyContinue)
  if ($rules.Count -ne 0) {
    Fail "[$Context] Expected 0 firewall rules named '$FirewallRuleName', found $($rules.Count)."
  }
}

function Assert-ServiceInstalledAndRunning([string]$Context) {
  $svcs = @(Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue)
  if ($svcs.Count -ne 1) {
    Fail "[$Context] Expected exactly 1 MovieCatalogService in SCM, found $($svcs.Count)."
  }
  $svc = $svcs[0]
  if ($svc.State -ne 'Running') {
    Fail "[$Context] Expected MovieCatalogService State='Running', actual='$($svc.State)'."
  }
  if ($svc.StartMode -ne 'Auto') {
    Fail "[$Context] Expected MovieCatalogService StartMode='Auto', actual='$($svc.StartMode)'."
  }
  if ($svc.StartName -notmatch 'LocalService') {
    Fail "[$Context] Expected MovieCatalogService account LocalService, actual='$($svc.StartName)'."
  }
  $expectedSvcExe = Join-Path $Script:InstallDir 'service\MovieCatalogService.exe'
  if ($svc.PathName.IndexOf($expectedSvcExe, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Fail "[$Context] MovieCatalogService PathName '$($svc.PathName)' does not point to '$expectedSvcExe'."
  }
  return $svc
}

function Assert-NoServiceInstalled([string]$Context) {
  $svc = Get-CimInstance -ClassName Win32_Service -Filter "Name='MovieCatalogService'" -ErrorAction SilentlyContinue
  if ($null -ne $svc) {
    Fail "[$Context] Expected MovieCatalogService to be absent from SCM, found state='$($svc.State)'."
  }
}

function Assert-HkcuTrayStartup([string]$Context) {
  $prop = Get-ItemProperty -Path $Script:HkcuRunPath -Name $Script:HkcuValueName -ErrorAction SilentlyContinue
  if ($null -eq $prop -or $prop.PSObject.Properties.Match($Script:HkcuValueName).Count -eq 0) {
    Fail "[$Context] Missing HKCU Run value '$($Script:HkcuValueName)'."
  }
  $actual = [string]$prop.($Script:HkcuValueName)
  $expected = "`"$(Join-Path $Script:InstallDir 'tray\MovieCatalog.Tray.exe')`""
  if (-not $actual.Equals($expected, [System.StringComparison]::OrdinalIgnoreCase)) {
    Fail "[$Context] HKCU Run value mismatch: expected '$expected', actual '$actual'."
  }
}

function Assert-NoHkcuTrayStartup([string]$Context) {
  $prop = Get-ItemProperty -Path $Script:HkcuRunPath -Name $Script:HkcuValueName -ErrorAction SilentlyContinue
  if ($null -ne $prop -and $prop.PSObject.Properties.Match($Script:HkcuValueName).Count -gt 0) {
    Fail "[$Context] Expected HKCU Run value '$($Script:HkcuValueName)' to be removed, still present: '$($prop.($Script:HkcuValueName))'."
  }
}

function Assert-ArpEntry([string]$ExpectedVer, [string]$Context) {
  if (-not (Test-Path -LiteralPath $Script:UninstallRegPath)) {
    Fail "[$Context] Missing Add/Remove Programs registry key: $($Script:UninstallRegPath)"
  }
  $arp = Get-ItemProperty -LiteralPath $Script:UninstallRegPath
  if ([string]$arp.DisplayVersion -ne $ExpectedVer) {
    Fail "[$Context] ARP DisplayVersion mismatch: expected '$ExpectedVer', actual '$($arp.DisplayVersion)'."
  }
  if ([string]$arp.DisplayName -ne 'MovieCatalog') {
    Fail "[$Context] ARP DisplayName mismatch: expected 'MovieCatalog', actual '$($arp.DisplayName)'."
  }
}

function Assert-NoArpEntry([string]$Context) {
  if (Test-Path -LiteralPath $Script:UninstallRegPath) {
    Fail "[$Context] Expected ARP registry key '$($Script:UninstallRegPath)' to be removed."
  }
}

function Assert-NarrowAcls([string]$Context) {
  # Verify BUILTIN\Users has NO Modify/Write/FullControl on InstallDir, ProgramData root, data, logs, run, or config.json
  $installAcl = Get-Acl -LiteralPath $Script:InstallDir
  foreach ($ace in $installAcl.Access) {
    if ($ace.IdentityReference.Value -match 'BUILTIN\\Users$' -and $ace.AccessControlType -eq 'Allow') {
      $rightsStr = $ace.FileSystemRights.ToString()
      if ($rightsStr -match 'Write|Modify|FullControl|Delete') {
        Fail "[$Context] InstallDir '$($Script:InstallDir)' grants unsafe write/modify rights to BUILTIN\Users: $rightsStr"
      }
    }
  }
  $protectedPaths = @(
    $Script:ProgramDataDir,
    (Join-Path $Script:ProgramDataDir 'data'),
    (Join-Path $Script:ProgramDataDir 'logs'),
    (Join-Path $Script:ProgramDataDir 'run')
  )
  $cfgFile = Join-Path $Script:ProgramDataDir 'config.json'
  if (Test-Path -LiteralPath $cfgFile -PathType Leaf) {
    $protectedPaths += $cfgFile
  }
  foreach ($protectedDir in $protectedPaths) {
    $acl = Get-Acl -LiteralPath $protectedDir
    foreach ($ace in $acl.Access) {
      if ($ace.IdentityReference.Value -match 'BUILTIN\\Users$' -and $ace.AccessControlType -eq 'Allow') {
        $rightsStr = $ace.FileSystemRights.ToString()
        if ($rightsStr -match 'Write|Modify|FullControl|Delete') {
          Fail "[$Context] '$protectedDir' grants unsafe write/modify rights to BUILTIN\Users: $rightsStr"
        }
      }
    }
  }

  # Verify Library explicitly grants BUILTIN\Users Modify (OI)(CI)(M) (not FullControl) AND preserves LocalService Modify
  $libraryDir = Join-Path $Script:ProgramDataDir 'Library'
  $libraryAcl = Get-Acl -LiteralPath $libraryDir
  $expectedInherit = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
  $modifyBit = [System.Security.AccessControl.FileSystemRights]::Modify
  $fullBit = [System.Security.AccessControl.FileSystemRights]::FullControl
  $usersLibraryModifyOk = $false
  $localServiceLibraryModifyOk = $false
  foreach ($ace in $libraryAcl.Access) {
    $sid = ''
    try {
      $sid = $ace.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
    } catch {
      $sid = ''
    }
    if ($sid -eq 'S-1-5-32-545') {
      if ($ace.AccessControlType -eq 'Deny') {
        Fail "[$Context] Library '$libraryDir' has an unexpected Deny ACE for BUILTIN\Users: $($ace.FileSystemRights)"
      }
      if (($ace.FileSystemRights -band $fullBit) -eq $fullBit) {
        Fail "[$Context] Library '$libraryDir' grants overly broad FullControl to BUILTIN\Users (expected Modify only)."
      }
      if ((($ace.FileSystemRights -band $modifyBit) -eq $modifyBit) -and (($ace.InheritanceFlags -band $expectedInherit) -eq $expectedInherit)) {
        $usersLibraryModifyOk = $true
      }
    }
    if ($sid -eq 'S-1-5-19' -and $ace.AccessControlType -eq 'Allow') {
      if ((($ace.FileSystemRights -band $modifyBit) -eq $modifyBit) -and (($ace.InheritanceFlags -band $expectedInherit) -eq $expectedInherit)) {
        $localServiceLibraryModifyOk = $true
      }
    }
  }
  if (-not $usersLibraryModifyOk) {
    $aceDump = ($libraryAcl.Access | ForEach-Object { "$($_.IdentityReference):$($_.AccessControlType):$($_.FileSystemRights):$($_.InheritanceFlags)" }) -join '; '
    Fail "[$Context] Library '$libraryDir' missing required BUILTIN\Users (OI)(CI)(M) Modify ACE. Actual ACEs: $aceDump"
  }
  if (-not $localServiceLibraryModifyOk) {
    $aceDump = ($libraryAcl.Access | ForEach-Object { "$($_.IdentityReference):$($_.AccessControlType):$($_.FileSystemRights):$($_.InheritanceFlags)" }) -join '; '
    Fail "[$Context] Library '$libraryDir' missing required NT AUTHORITY\LocalService (OI)(CI)(M) Modify ACE. Actual ACEs: $aceDump"
  }

  # Verify narrow BU service control SDDL (present, without DC/WD/WO/SD/GA)
  $sdLines = @(& sc.exe sdshow MovieCatalogService 2>&1)
  $sddl = (($sdLines | ForEach-Object { [string]$_ }) -join '').Trim()
  if ($sddl.IndexOf('(A;;CCLCSWRPWPLOCRRC;;;BU)', [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Fail "[$Context] MovieCatalogService missing narrow BU SDDL ACE. Actual: $sddl"
  }
  if ($sddl -match '\(A;;[^)]*(DC|WD|WO|SD|GA)[^)]*;;;BU\)') {
    Fail "[$Context] MovieCatalogService grants overly broad BU SDDL rights: $sddl"
  }
}

function Assert-UnprivilegedLibraryWriteAndDataDenied([string]$Context, [string]$ExistingSubdir = '') {
  $tempUserName = 'mc_inst_std'
  $createdTempUser = $false
  $unprivWork = Join-Path $env:SystemDrive ('MovieCatalog-InstUnpriv-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  try {
    $null = New-Item -ItemType Directory -Path $unprivWork -Force
    $icaclsOut = @(& icacls $unprivWork /grant '*S-1-5-32-545:(OI)(CI)(M)' /T /C 2>&1)
    if ($LASTEXITCODE -ne 0) {
      Fail "[$Context] Failed to grant BUILTIN\Users modify on '$unprivWork' (exit $LASTEXITCODE): $($icaclsOut -join ' ')"
    }

    $existingLocal = Get-LocalUser -Name $tempUserName -ErrorAction SilentlyContinue
    if ($null -ne $existingLocal) {
      Remove-LocalUser -Name $tempUserName
    }
    $pwPlain = 'McInst!7xK#' + ([Guid]::NewGuid().ToString('N').Substring(0, 8))
    $secPw = ConvertTo-SecureString -String $pwPlain -AsPlainText -Force
    $null = New-LocalUser -Name $tempUserName -Password $secPw -Description 'Temp standard user for MovieCatalog Library ACL check'
    $createdTempUser = $true
    Add-LocalGroupMember -Group 'Users' -Member $tempUserName -ErrorAction SilentlyContinue

    $unprivScriptFile = Join-Path $unprivWork 'check-library-acl.ps1'
    $unprivResultFile = Join-Path $unprivWork 'result.json'
    $unprivErrorFile = Join-Path $unprivWork 'error.txt'

    $childScript = @'
param(
  [string]$LibraryDir,
  [string]$DataDir,
  [string]$RunDir,
  [string]$ConfigPath,
  [string]$ResultPath,
  [string]$ErrorPath,
  [string]$ExistingSubdir = ''
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

try {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($id)
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Unprivileged Library ACL check unexpectedly ran with Administrator role.'
  }

  # 1. Standard user MUST be able to create subfolder, write, modify, and delete files under Library
  $probeDir = Join-Path $LibraryDir '_unpriv_acl_probe'
  $probeFile = Join-Path $probeDir '0001- Poster Test.jpg'
  try {
    $null = New-Item -ItemType Directory -Path $probeDir -Force
    [System.IO.File]::WriteAllBytes($probeFile, [byte[]]@(0xFF, 0xD8, 0xFF, 0xD9))
    [System.IO.File]::WriteAllBytes($probeFile, [byte[]]@(0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xD9))
    $readBack = [System.IO.File]::ReadAllBytes($probeFile)
    if ($readBack.Length -ne 6) {
      throw "Expected 6 bytes read back from '$probeFile', got $($readBack.Length)."
    }
    Remove-Item -LiteralPath $probeFile -Force
    Remove-Item -LiteralPath $probeDir -Force
  } finally {
    if (Test-Path -LiteralPath $probeDir) {
      Remove-Item -LiteralPath $probeDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  # 2. If an existing Library subfolder was provided (e.g. post-upgrade reconcile), verify write/modify/delete there too
  $existingSubdirOk = $true
  if (-not [string]::IsNullOrWhiteSpace($ExistingSubdir)) {
    $subProbeFile = Join-Path $ExistingSubdir '_unpriv_sub_probe.jpg'
    try {
      [System.IO.File]::WriteAllBytes($subProbeFile, [byte[]]@(0xFF, 0xD8, 0xFF, 0xD9))
      [System.IO.File]::WriteAllBytes($subProbeFile, [byte[]]@(0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xD9))
      Remove-Item -LiteralPath $subProbeFile -Force
    } finally {
      if (Test-Path -LiteralPath $subProbeFile) {
        Remove-Item -LiteralPath $subProbeFile -Force -ErrorAction SilentlyContinue
      }
    }
  }

  # 3. Standard user MUST be DENIED write into data\
  $dataProbe = Join-Path $DataDir '_unpriv_denied.txt'
  $dataWriteDenied = $false
  try {
    [System.IO.File]::WriteAllText($dataProbe, 'should-not-succeed')
  } catch [System.UnauthorizedAccessException] {
    $dataWriteDenied = $true
  }
  if (-not $dataWriteDenied) {
    Remove-Item -LiteralPath $dataProbe -Force -ErrorAction SilentlyContinue
    throw "Standard user unexpectedly succeeded writing to locked DataDir '$dataProbe'."
  }

  # 4. Standard user MUST be DENIED write into run\
  $runProbe = Join-Path $RunDir '_unpriv_denied.txt'
  $runWriteDenied = $false
  try {
    [System.IO.File]::WriteAllText($runProbe, 'should-not-succeed')
  } catch [System.UnauthorizedAccessException] {
    $runWriteDenied = $true
  }
  if (-not $runWriteDenied) {
    Remove-Item -LiteralPath $runProbe -Force -ErrorAction SilentlyContinue
    throw "Standard user unexpectedly succeeded writing to locked RunDir '$runProbe'."
  }

  # 5. If config.json exists, standard user MUST be DENIED opening it for write
  $configWriteDenied = $true
  if (-not [string]::IsNullOrWhiteSpace($ConfigPath) -and (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    $configWriteDenied = $false
    $fs = $null
    try {
      $fs = [System.IO.File]::Open($ConfigPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Write)
    } catch [System.UnauthorizedAccessException] {
      $configWriteDenied = $true
    } finally {
      if ($null -ne $fs) { $fs.Dispose() }
    }
    if (-not $configWriteDenied) {
      throw "Standard user unexpectedly opened locked config.json '$ConfigPath' for write."
    }
  }

  $out = [ordered]@{
    ok = $true
    isAdmin = $false
    userName = $id.Name
    libraryWriteOk = $true
    existingSubdirWriteOk = $existingSubdirOk
    dataWriteDenied = $dataWriteDenied
    runWriteDenied = $runWriteDenied
    configWriteDenied = $configWriteDenied
  }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($ResultPath, ($out | ConvertTo-Json -Depth 4), $utf8NoBom)
} catch {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $errMsg = $_.Exception.Message + "`n" + $_.ScriptStackTrace
  [System.IO.File]::WriteAllText($ErrorPath, $errMsg, $utf8NoBom)
  exit 1
}
'@

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($unprivScriptFile, ($childScript + "`n"), $utf8NoBom)

    $cred = New-Object System.Management.Automation.PSCredential(".\$tempUserName", $secPw)
    $pwshExe = (Get-Process -Id $PID).Path
    $argList = @(
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', ('"' + $unprivScriptFile + '"'),
      '-LibraryDir', ('"' + (Join-Path $Script:ProgramDataDir 'Library') + '"'),
      '-DataDir', ('"' + (Join-Path $Script:ProgramDataDir 'data') + '"'),
      '-RunDir', ('"' + (Join-Path $Script:ProgramDataDir 'run') + '"'),
      '-ConfigPath', ('"' + (Join-Path $Script:ProgramDataDir 'config.json') + '"'),
      '-ResultPath', ('"' + $unprivResultFile + '"'),
      '-ErrorPath', ('"' + $unprivErrorFile + '"')
    )
    if (-not [string]::IsNullOrWhiteSpace($ExistingSubdir)) {
      $argList += @('-ExistingSubdir', ('"' + $ExistingSubdir + '"'))
    }
    $proc = Start-Process -FilePath $pwshExe -ArgumentList $argList -Credential $cred -WorkingDirectory $unprivWork -Wait -PassThru -WindowStyle Hidden
    if ($proc.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $unprivResultFile -PathType Leaf)) {
      $detail = if (Test-Path -LiteralPath $unprivErrorFile -PathType Leaf) {
        Get-Content -LiteralPath $unprivErrorFile -Raw -Encoding UTF8
      } else {
        '<no error log written>'
      }
      Fail "[$Context] Unprivileged Library write / data-denied check failed (exit $($proc.ExitCode)):`n$detail"
    }
    $resObj = Get-Content -LiteralPath $unprivResultFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -eq $resObj -or -not $resObj.ok -or -not $resObj.libraryWriteOk -or -not $resObj.dataWriteDenied -or -not $resObj.runWriteDenied -or -not $resObj.configWriteDenied) {
      Fail "[$Context] Unprivileged Library write check returned unexpected payload: $($resObj | ConvertTo-Json -Compress)"
    }
  } finally {
    if ($createdTempUser) {
      try { Remove-LocalUser -Name $tempUserName -ErrorAction SilentlyContinue } catch { }
    }
    if (Test-Path -LiteralPath $unprivWork) {
      Remove-Item -LiteralPath $unprivWork -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Assert-HttpAndWsHealthy([int]$Port, [string]$ExpectedVer, [string]$Context) {
  $configUrl = "http://127.0.0.1:$Port/api/config"
  $moviesUrl = "http://127.0.0.1:$Port/api/movies"
  $httpDeadline = (Get-Date).AddSeconds(15)
  $cfgStatus = $null
  $cfgVersion = ''
  $moviesStatus = $null
  $lastHttpErr = ''
  $httpReady = $false

  while ((Get-Date) -lt $httpDeadline) {
    $cfgStatus = $null
    $cfgVersion = ''
    $moviesStatus = $null
    $lastHttpErr = ''
    try {
      $cfgResp = Invoke-WebRequest -Uri $configUrl -UseBasicParsing -TimeoutSec 5
      $cfgStatus = [int]$cfgResp.StatusCode
      if ($cfgStatus -ne 200) {
        $lastHttpErr = "GET /api/config returned HTTP $cfgStatus"
      } else {
        $cfg = $cfgResp.Content | ConvertFrom-Json
        $cfgVersion = [string]$cfg.version
        if ($cfgVersion -ne $ExpectedVer) {
          $lastHttpErr = "GET /api/config version mismatch: expected '$ExpectedVer', actual '$cfgVersion'"
        } else {
          $moviesResp = Invoke-WebRequest -Uri $moviesUrl -UseBasicParsing -TimeoutSec 5
          $moviesStatus = [int]$moviesResp.StatusCode
          if ($moviesStatus -ne 200) {
            $lastHttpErr = "GET /api/movies returned HTTP $moviesStatus"
          } else {
            $httpReady = $true
            break
          }
        }
      }
    } catch {
      $lastHttpErr = $_.Exception.Message
    }
    Start-Sleep -Milliseconds 500
  }

  $httpSummary = "configUrl=$configUrl status=$cfgStatus version='$cfgVersion' (expected '$ExpectedVer'); moviesUrl=$moviesUrl status=$moviesStatus; error='$lastHttpErr'"
  if (-not $httpReady) {
    Write-Host "[$Context] HTTP readiness probe failed: $httpSummary"
    Dump-InstallerDiagnostics "[$Context] HTTP readiness failed"
    Fail "[$Context] HTTP readiness probe failed within 15s ($httpSummary)."
  }

  # Verify WebSocket hello -> hello:ack handshake using bundled node.exe (exact server/realtime/ws-server.js protocol)
  $nodeExe = Join-Path $Script:InstallDir 'runtime\node.exe'
  $wsUrl = "ws://127.0.0.1:$Port"
  $wsProbeScript = @"
const WebSocket = require(require('path').join(process.cwd(), 'node_modules', 'ws'));
const ws = new WebSocket('ws://127.0.0.1:$Port');
let opened = false;
let done = false;
const seen = [];
const finish = (code, out, isErr) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  try { ws.close(); } catch {}
  if (isErr) console.error(out); else console.log(out);
  process.exit(code);
};
const timer = setTimeout(() => {
  finish(1, 'WS timeout after 8000ms (opened=' + opened + ', seen=' + JSON.stringify(seen) + ')', true);
}, 8000);
ws.on('open', () => {
  opened = true;
  ws.send(JSON.stringify({ type: 'hello', payload: { role: 'customer' } }));
});
ws.on('message', (raw) => {
  let msg;
  try {
    msg = JSON.parse(String(raw));
  } catch (err) {
    finish(1, 'WS non-JSON frame: ' + String(raw).slice(0, 200), true);
    return;
  }
  seen.push(msg && msg.type ? msg.type : typeof msg);
  if (msg && msg.type === 'hello:ack') {
    if (!msg.payload || msg.payload.role !== 'customer' || typeof msg.payload.protocol !== 'number') {
      finish(1, 'WS invalid hello:ack payload: ' + JSON.stringify(msg), true);
      return;
    }
    finish(0, JSON.stringify(msg), false);
    return;
  }
  if (msg && (msg.type === 'hello:error' || msg.type === 'error')) {
    finish(2, 'WS server rejected handshake: ' + JSON.stringify(msg), true);
  }
});
ws.on('close', (code, reasonBuf) => {
  const reason = Buffer.isBuffer(reasonBuf) ? reasonBuf.toString('utf8') : String(reasonBuf || '');
  finish(opened ? 2 : 1, 'WS closed before hello:ack (code=' + code + ', reason=' + reason + ', opened=' + opened + ', seen=' + JSON.stringify(seen) + ')', true);
});
ws.on('error', (err) => {
  finish(1, 'WS error (' + (err.code || 'ERR') + '): ' + err.message, true);
});
"@
  $tmpWs = Join-Path $Script:LogScratchDir 'ws-probe.cjs'
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($tmpWs, $wsProbeScript, $utf8NoBom)
  Push-Location (Join-Path $Script:InstallDir 'app')
  try {
    $wsDeadline = (Get-Date).AddSeconds(15)
    $wsExit = 1
    $wsOutText = ''
    while ($true) {
      $global:LASTEXITCODE = 0
      $wsOut = @(& $nodeExe $tmpWs 2>&1)
      $wsExit = $LASTEXITCODE
      $wsOutText = ($wsOut -join ' ').Trim()
      if ($wsExit -eq 0) {
        break
      }
      # Exit code 2 indicates explicit protocol/handshake rejection or server close: fail immediately
      if ($wsExit -eq 2 -or (Get-Date) -ge $wsDeadline) {
        Write-Host "[$Context] WebSocket probe failed against $wsUrl (exit $wsExit): $wsOutText"
        Write-Host "[$Context] Preceding HTTP probe result: $httpSummary"
        Dump-InstallerDiagnostics "[$Context] WebSocket probe failed"
        Fail "[$Context] WebSocket probe failed (exit $wsExit): $wsOutText"
      }
      Start-Sleep -Milliseconds 500
    }
  } finally {
    Pop-Location
    Remove-Item -LiteralPath $tmpWs -Force -ErrorAction SilentlyContinue
  }
}

function Assert-TrayPipeProbeHealthy([string]$Context) {
  $trayExe = Join-Path $Script:InstallDir 'tray\MovieCatalog.Tray.exe'
  $deadline = (Get-Date).AddSeconds(30)
  $last = $null
  while ((Get-Date) -lt $deadline) {
    $last = Invoke-TrayVerifyStartup -TrayExePath $trayExe
    if ($null -ne $last -and
        [bool]$last.verifyStartupOk -and
        [bool]$last.singleInstanceOk -and
        ([string]$last.scmState -eq 'Running') -and
        [bool]$last.appReady -and
        [bool]$last.pipeAvailable) {
      return $last
    }
    Start-Sleep -Milliseconds 500
  }
  Fail "[$Context] Tray --verify-startup did not report pipeAvailable=true within 30s. Last payload: $($last | ConvertTo-Json -Compress)"
}

function Get-FileHashesMap([string[]]$FilePaths) {
  $map = [ordered]@{}
  foreach ($fp in $FilePaths) {
    if (-not (Test-Path -LiteralPath $fp -PathType Leaf)) {
      Fail "Expected sentinel file missing for SHA-256 snapshot: $fp"
    }
    $map[$fp] = (Get-FileHash -LiteralPath $fp -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  return $map
}

function Assert-FileHashesUnchanged($BeforeMap, [string]$Context) {
  foreach ($fp in $BeforeMap.Keys) {
    if (-not (Test-Path -LiteralPath $fp -PathType Leaf)) {
      Fail "[$Context] Preserved user data file disappeared: $fp"
    }
    $afterSha = (Get-FileHash -LiteralPath $fp -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($afterSha -ne $BeforeMap[$fp]) {
      Fail "[$Context] Preserved user data file was modified: $fp (before=$($BeforeMap[$fp]), after=$afterSha)"
    }
  }
}

function Assert-ServiceAutoStartAndRecoveryConfig([string]$Context) {
  $qcLines = @(& sc.exe qc MovieCatalogService 2>&1)
  $qcExit = $LASTEXITCODE
  $qcText = ($qcLines | ForEach-Object { [string]$_ }) -join "`n"
  if ($qcExit -ne 0 -or ($qcText -notmatch 'AUTO_START') -or ($qcText -match 'DELAYED') -or ($qcText -notmatch 'LocalService')) {
    Dump-InstallerDiagnostics "[$Context] sc.exe qc check failed"
    Fail "[$Context] MovieCatalogService SCM auto-start/account configuration mismatch (expected immediate AUTO_START without DELAYED, LocalService; exit $qcExit): $qcText"
  }
  $svcRegPath = 'HKLM:\SYSTEM\CurrentControlSet\Services\MovieCatalogService'
  if (Test-Path -LiteralPath $svcRegPath) {
    $svcReg = Get-ItemProperty -LiteralPath $svcRegPath -ErrorAction SilentlyContinue
    if ($null -ne $svcReg -and $svcReg.PSObject.Properties.Match('DelayedAutostart').Count -gt 0 -and [int]$svcReg.DelayedAutostart -ne 0) {
      Dump-InstallerDiagnostics "[$Context] DelayedAutostart registry value is non-zero"
      Fail "[$Context] MovieCatalogService registry DelayedAutostart is $($svcReg.DelayedAutostart) (expected 0 or absent)."
    }
  }
  $qfLines = @(& sc.exe qfailure MovieCatalogService 2>&1)
  $qfExit = $LASTEXITCODE
  $qfText = ($qfLines | ForEach-Object { [string]$_ }) -join "`n"
  if ($qfExit -ne 0 -or ($qfText -notmatch 'RESTART')) {
    Dump-InstallerDiagnostics "[$Context] sc.exe qfailure check failed"
    Fail "[$Context] MovieCatalogService missing SCM failure RESTART recovery action (exit $qfExit): $qfText"
  }
}

function Assert-BinaryVersionConsistency([string]$ExpectedVer, [string]$Context) {
  foreach ($relBin in @('tray\MovieCatalog.Tray.exe', 'app\native\MovieCatalog.PipeHost.exe')) {
    $binPath = Join-Path $Script:InstallDir $relBin
    $verInfo = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($binPath)
    if ([string]::IsNullOrWhiteSpace($verInfo.FileVersion) -or (-not $verInfo.FileVersion.StartsWith($ExpectedVer))) {
      Fail "[$Context] Installed '$relBin' FileVersion mismatch: expected prefix '$ExpectedVer', got '$($verInfo.FileVersion)'."
    }
  }
}

function Assert-NoOrphanInstallProcesses([string]$Context) {
  $normInstall = [System.IO.Path]::GetFullPath($Script:InstallDir).TrimEnd('\') + '\'
  $targetNames = @('node.exe', 'MovieCatalog.PipeHost.exe', 'MovieCatalog.Tray.exe', 'MovieCatalogService.exe')
  $orphans = @()
  foreach ($procName in $targetNames) {
    $procs = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='$procName'" -ErrorAction SilentlyContinue)
    foreach ($p in $procs) {
      $exe = [string]$p.ExecutablePath
      if (-not [string]::IsNullOrWhiteSpace($exe)) {
        $normExe = [System.IO.Path]::GetFullPath($exe)
        if ($normExe.StartsWith($normInstall, [System.StringComparison]::OrdinalIgnoreCase)) {
          $orphans += "$procName (PID=$($p.ProcessId), Path=$normExe)"
        }
      }
    }
  }
  if ($orphans.Count -gt 0) {
    Dump-InstallerDiagnostics "[$Context] Orphan processes left after uninstall"
    Fail "[$Context] Found orphan process(es) still running from '$($Script:InstallDir)': $($orphans -join '; ')"
  }
}

$prevStageCopy = Join-Path $Script:LogScratchDir 'prev-stage'
$prevInstallerDir = Join-Path $Script:LogScratchDir 'prev-installer'
$tcpBlocker = $null

try {
  # Ensure clean starting state before Suite A
  if (Test-Path -LiteralPath (Join-Path $Script:InstallDir 'unins000.exe') -PathType Leaf) {
    $null = Invoke-SilentExecutable -ExePath (Join-Path $Script:InstallDir 'unins000.exe') -LogName 'preclean-uninstall.log'
    $null = Wait-DirectoryRemoved -DirPath $Script:InstallDir -TimeoutSec 15
  }
  if (Test-Path -LiteralPath $Script:ProgramDataDir) {
    Remove-Item -LiteralPath $Script:ProgramDataDir -Recurse -Force -ErrorAction SilentlyContinue
  }

  # =========================================================================
  # A + B. Clean Silent Install + Installed Tray Probe
  # =========================================================================
  Write-Host '=== Suite A: Clean Silent Install ==='
  $cleanRes = Invoke-SilentExecutable -ExePath $InstallerExe -LogName 'suite-a-clean-install.log'
  if ($cleanRes.exitCode -ne 0) {
    Dump-InstallerDiagnostics 'Suite A clean install failed'
    Fail "Suite A clean silent install failed with exit code $($cleanRes.exitCode)."
  }

  foreach ($rel in @(
    'runtime\node.exe',
    'app\server.js',
    'app\native\MovieCatalog.PipeHost.exe',
    'service\MovieCatalogService.exe',
    'service\MovieCatalogService.xml',
    'service\manage-firewall.ps1',
    'service\installer-actions.ps1',
    'tray\MovieCatalog.Tray.exe',
    'tray\install-tray-startup.ps1',
    'tray\uninstall-tray-startup.ps1',
    'unins000.exe'
  )) {
    $full = Join-Path $Script:InstallDir $rel
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      Fail "[Suite A] Installed file missing: $full"
    }
  }

  Assert-ArpEntry -ExpectedVer $ExpectedVersion -Context 'Suite A'
  Assert-BinaryVersionConsistency -ExpectedVer $ExpectedVersion -Context 'Suite A'
  $svcA = Assert-ServiceInstalledAndRunning -Context 'Suite A'
  Assert-ServiceAutoStartAndRecoveryConfig -Context 'Suite A'
  Assert-NarrowAcls -Context 'Suite A'
  Assert-UnprivilegedLibraryWriteAndDataDenied -Context 'Suite A'
  Assert-FirewallSinglePrivateRule -ExpectedPort 3000 -Context 'Suite A'
  Assert-HkcuTrayStartup -Context 'Suite A'
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $ExpectedVersion -Context 'Suite A'

  Write-Host '=== Suite B: Installed Tray Headless Probe (no interactive GUI) ==='
  $trayB = Assert-TrayPipeProbeHealthy -Context 'Suite B'
  Write-Host "Suite B passed: Tray --verify-startup reported scmState=$($trayB.scmState), appReady=$($trayB.appReady), pipeAvailable=$($trayB.pipeAvailable), port=$($trayB.port)"

  Write-Host '=== Suite B2: Service Survives Tray Exit ==='
  $svcPidBeforeTrayExit = [int]$svcA.ProcessId
  $trayExePath = Join-Path $Script:InstallDir 'tray\MovieCatalog.Tray.exe'
  $trayProc = $null
  try {
    $trayProc = Start-Process -FilePath $trayExePath -WorkingDirectory (Split-Path -Path $trayExePath -Parent) -PassThru
    Start-Sleep -Seconds 2
    if ($null -ne $trayProc -and (-not $trayProc.HasExited)) {
      try { $null = $trayProc.CloseMainWindow() } catch { }
      if (-not $trayProc.WaitForExit(2000)) {
        Stop-Process -Id $trayProc.Id -Force -ErrorAction SilentlyContinue
        $null = $trayProc.WaitForExit(5000)
      }
    }
  } finally {
    if ($null -ne $trayProc) { $trayProc.Dispose() }
  }
  $svcAfterTrayExit = Assert-ServiceInstalledAndRunning -Context 'Suite B2 (post Tray exit)'
  if ([int]$svcAfterTrayExit.ProcessId -ne $svcPidBeforeTrayExit) {
    Dump-InstallerDiagnostics 'Suite B2 service PID changed after Tray exit'
    Fail "[Suite B2] MovieCatalogService PID changed after Tray exit (before=$svcPidBeforeTrayExit, after=$($svcAfterTrayExit.ProcessId))."
  }
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $ExpectedVersion -Context 'Suite B2 (post Tray exit)'
  $null = Assert-TrayPipeProbeHealthy -Context 'Suite B2 (post Tray exit)'
  Write-Host "Suite B2 passed: MovieCatalogService stayed Running (PID $svcPidBeforeTrayExit unchanged) and healthy after Tray exit."

  Write-Host '=== Suite E3 & E4: Recovery (Service Stopped While Tray Probes + Tray Before Readiness & Reconnect) ==='
  $stopScriptA = Join-Path $Script:InstallDir 'service\stop-service.ps1'
  $global:LASTEXITCODE = 0
  $stopOutA = @(& $stopScriptA -PackageDir $Script:InstallDir 2>&1)
  if ($LASTEXITCODE -ne 0) {
    Dump-InstallerDiagnostics 'Suite E3 failed to stop service'
    Fail "[Suite E3] Failed to stop MovieCatalogService: $($stopOutA -join ' ')"
  }
  $trayWhileStopped = Invoke-TrayVerifyStartup -TrayExePath $trayExePath
  if (-not [bool]$trayWhileStopped.verifyStartupOk -or
      [string]$trayWhileStopped.scmState -ne 'Stopped' -or
      [bool]$trayWhileStopped.appReady -or
      [bool]$trayWhileStopped.pipeAvailable) {
    Dump-InstallerDiagnostics 'Suite E3 unexpected Tray payload while service Stopped'
    Fail "[Suite E3] Unexpected Tray probe while service Stopped: $($trayWhileStopped | ConvertTo-Json -Compress)"
  }
  Write-Host "Suite E3 passed: Tray probed gracefully while service Stopped (scmState=$($trayWhileStopped.scmState), appReady=$($trayWhileStopped.appReady), pipeAvailable=$($trayWhileStopped.pipeAvailable))."

  # Trigger non-blocking SCM start and probe Tray immediately (before full HTTP/Pipe readiness), then confirm clean reconnect
  $scStartOut = @(& sc.exe start MovieCatalogService 2>&1)
  $scStartExit = $LASTEXITCODE
  if ($scStartExit -ne 0) {
    Dump-InstallerDiagnostics 'Suite E4 sc.exe start failed'
    Fail "[Suite E4] sc.exe start MovieCatalogService failed (exit $scStartExit): $($scStartOut -join ' ')"
  }
  $trayBeforeReady = Invoke-TrayVerifyStartup -TrayExePath $trayExePath
  if (-not [bool]$trayBeforeReady.verifyStartupOk -or (-not [bool]$trayBeforeReady.singleInstanceOk)) {
    Dump-InstallerDiagnostics 'Suite E4 Tray crashed before service readiness'
    Fail "[Suite E4] Tray failed pre-readiness startup probe: $($trayBeforeReady | ConvertTo-Json -Compress)"
  }
  $trayReconnected = Assert-TrayPipeProbeHealthy -Context 'Suite E4 (post-start reconnect)'
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $ExpectedVersion -Context 'Suite E4 (post-start reconnect)'
  Write-Host "Suite E4 passed: Tray survived pre-readiness state (initial scmState=$($trayBeforeReady.scmState), initial pipe=$($trayBeforeReady.pipeAvailable)) and reconnected cleanly (pipeAvailable=$($trayReconnected.pipeAvailable))."

  # Clean uninstall before Suite C so Suite C starts from version-stamped previous build (6.0.0 -> 6.0.1)
  $uninstBeforeC = Invoke-SilentExecutable -ExePath (Join-Path $Script:InstallDir 'unins000.exe') -LogName 'pre-suite-c-uninstall.log'
  if ($uninstBeforeC.exitCode -ne 0) {
    Dump-InstallerDiagnostics 'Pre-Suite C uninstall failed'
    Fail "Pre-Suite C uninstall failed with exit code $($uninstBeforeC.exitCode)."
  }
  $null = Wait-DirectoryRemoved -DirPath $Script:InstallDir -TimeoutSec 15
  if (Test-Path -LiteralPath $Script:ProgramDataDir) {
    Remove-Item -LiteralPath $Script:ProgramDataDir -Recurse -Force -ErrorAction SilentlyContinue
  }

  # =========================================================================
  # C1. Real Version-Stamped Previous Build Upgrade (6.0.0 -> 6.0.1)
  # =========================================================================
  Write-Host "=== Suite C1: Real Version-Stamped Previous Build Upgrade ($PreviousTestVersion -> $ExpectedVersion) ==="
  Copy-Item -LiteralPath $StageDir -Destination $prevStageCopy -Recurse -Force
  # Stamp app/package.json and manifest.json in the temporary previous-build staging copy so HTTP /api/config proves the real version transition
  $prevPkgPath = Join-Path $prevStageCopy 'app\package.json'
  $prevPkgObj = Get-Content -LiteralPath $prevPkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $prevPkgObj.version = $PreviousTestVersion
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($prevPkgPath, (($prevPkgObj | ConvertTo-Json -Depth 10) + "`n"), $utf8NoBom)

  $prevManifestPath = Join-Path $prevStageCopy 'manifest.json'
  $prevManifestObj = Get-Content -LiteralPath $prevManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $prevManifestObj.version = $PreviousTestVersion
  [System.IO.File]::WriteAllText($prevManifestPath, (($prevManifestObj | ConvertTo-Json -Depth 10) + "`n"), $utf8NoBom)

  $buildScript = Join-Path $RepoRoot 'scripts\windows\build-installer.ps1'
  $buildPrevParams = @{
    RepoRoot = $RepoRoot
    StageDir = $prevStageCopy
    OutputDir = $prevInstallerDir
    OutputBaseFilename = "MovieCatalog-Setup-x64-$PreviousTestVersion-test"
    VersionOverride = $PreviousTestVersion
    InnoVersion = $InnoVersion
    InnoSha256 = $InnoSha256
  }
  if (-not [string]::IsNullOrWhiteSpace($ToolDir)) {
    $buildPrevParams['ToolDir'] = $ToolDir
  }
  $global:LASTEXITCODE = 0
  $prevBuildOut = @(& $buildScript @buildPrevParams 2>&1)
  if ($LASTEXITCODE -ne 0) {
    Fail "Failed to build version-stamped previous test installer ($PreviousTestVersion): $($prevBuildOut -join "`n")"
  }
  $prevInstallerExe = Join-Path $prevInstallerDir "MovieCatalog-Setup-x64-$PreviousTestVersion-test.exe"
  if (-not (Test-Path -LiteralPath $prevInstallerExe -PathType Leaf)) {
    Fail "Version-stamped previous test installer missing at: $prevInstallerExe"
  }

  $prevInstallRes = Invoke-SilentExecutable -ExePath $prevInstallerExe -LogName 'suite-c1-install-prev.log'
  if ($prevInstallRes.exitCode -ne 0) {
    Dump-InstallerDiagnostics "Suite C1 previous build ($PreviousTestVersion) install failed"
    Fail "Suite C1 install of version-stamped $PreviousTestVersion failed (exit $($prevInstallRes.exitCode))."
  }
  Assert-ArpEntry -ExpectedVer $PreviousTestVersion -Context 'Suite C1 (pre-upgrade)'
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $PreviousTestVersion -Context 'Suite C1 (pre-upgrade)'

  # Seed realistic ProgramData files (Library poster, orders, metadata, auth, backup, config.json) and record SHA-256s
  $posterDir = Join-Path $Script:ProgramDataDir 'Library\Movies\Action'
  $backupsDir = Join-Path $Script:ProgramDataDir 'data\backups'
  $null = New-Item -ItemType Directory -Path $posterDir -Force
  $null = New-Item -ItemType Directory -Path $backupsDir -Force

  $sentinelPoster = Join-Path $posterDir '0001- Upgrade Sentinel 2024.jpg'
  $sentinelOrders = Join-Path $Script:ProgramDataDir 'data\orders.json'
  $sentinelMeta = Join-Path $Script:ProgramDataDir 'data\metadata.json'
  $sentinelAuth = Join-Path $Script:ProgramDataDir 'data\auth.json'
  $sentinelBackup = Join-Path $backupsDir 'orders.20261211.json'
  $sentinelConfig = Join-Path $Script:ProgramDataDir 'config.json'

  # Write valid JPEG header bytes + deterministic payload for poster and schema-valid durable JSON stores
  [byte[]]$jpegBytes = @(0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9)
  [System.IO.File]::WriteAllBytes($sentinelPoster, $jpegBytes)
  [System.IO.File]::WriteAllText($sentinelOrders, '{"version":1,"nextNumber":2,"orders":[{"id":"order-1","number":1,"status":"new","customerName":"Phase4-Upgrade-Test","note":"","items":[],"createdAt":"2026-12-11T00:00:00.000Z","updatedAt":"2026-12-11T00:00:00.000Z"}]}' + "`n", $utf8NoBom)
  [System.IO.File]::WriteAllText($sentinelMeta, '{"version":1,"items":{"0001":{"imdbRating":8.5,"plotSummary":"Preserved across upgrade","updatedAt":"2026-12-11T00:00:00.000Z"}}}' + "`n", $utf8NoBom)
  [System.IO.File]::WriteAllText($sentinelAuth, '{"username":"shopadmin","salt":"0011223344556677","hash":"aabbccddeeff0011"}' + "`n", $utf8NoBom)
  [System.IO.File]::WriteAllText($sentinelBackup, '{"backupSentinel":true}' + "`n", $utf8NoBom)
  [System.IO.File]::WriteAllText($sentinelConfig, '{"port":3000}' + "`n", $utf8NoBom)

  $sentinelFiles = @($sentinelPoster, $sentinelOrders, $sentinelMeta, $sentinelAuth, $sentinelBackup, $sentinelConfig)
  $beforeUpgradeHashes = Get-FileHashesMap -FilePaths $sentinelFiles

  # Simulate an existing installation that had DelayedAutostart enabled (e.g. pre-fix WinSW <delayedAutoStart> quirk)
  # AND lacked BUILTIN\Users write permissions on Library (pre-fix v6.1.1 ACL hardening)
  $delayOut = @(& sc.exe config MovieCatalogService start= delayed-auto 2>&1)
  if ($LASTEXITCODE -ne 0) {
    Fail "[Suite C1 (pre-upgrade)] Failed to set simulated delayed-auto start mode: $($delayOut -join ' ')"
  }
  $preDelayQc = (@(& sc.exe qc MovieCatalogService 2>&1) | ForEach-Object { [string]$_ }) -join "`n"
  if ($preDelayQc -notmatch 'DELAYED') {
    Fail "[Suite C1 (pre-upgrade)] Expected sc.exe qc to show DELAYED before upgrade simulation, got: $preDelayQc"
  }
  $libDirPre = Join-Path $Script:ProgramDataDir 'Library'
  $lockLibOut = @(& icacls $libDirPre /remove:g '*S-1-5-32-545' /T /C 2>&1)
  if ($LASTEXITCODE -ne 0) {
    Fail "[Suite C1 (pre-upgrade)] Failed to simulate pre-fix locked Library ACL: $($lockLibOut -join ' ')"
  }

  # Upgrade to current build silently over running previous build
  $upgradeRes = Invoke-SilentExecutable -ExePath $InstallerExe -LogName 'suite-c1-upgrade-to-current.log'
  if ($upgradeRes.exitCode -ne 0) {
    Dump-InstallerDiagnostics "Suite C1 upgrade ($PreviousTestVersion -> $ExpectedVersion) failed"
    Fail "Suite C1 upgrade ($PreviousTestVersion -> $ExpectedVersion) failed with exit code $($upgradeRes.exitCode)."
  }

  Assert-ArpEntry -ExpectedVer $ExpectedVersion -Context 'Suite C1 (post-upgrade)'
  $null = Assert-ServiceInstalledAndRunning -Context 'Suite C1 (post-upgrade)'
  Assert-ServiceAutoStartAndRecoveryConfig -Context 'Suite C1 (post-upgrade)'
  Assert-NarrowAcls -Context 'Suite C1 (post-upgrade)'
  Assert-UnprivilegedLibraryWriteAndDataDenied -Context 'Suite C1 (post-upgrade)' -ExistingSubdir $posterDir
  Assert-FirewallSinglePrivateRule -ExpectedPort 3000 -Context 'Suite C1 (post-upgrade)'
  Assert-HkcuTrayStartup -Context 'Suite C1 (post-upgrade)'
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $ExpectedVersion -Context 'Suite C1 (post-upgrade)'
  $null = Assert-TrayPipeProbeHealthy -Context 'Suite C1 (post-upgrade)'
  Assert-FileHashesUnchanged -BeforeMap $beforeUpgradeHashes -Context 'Suite C1 (post-upgrade)'
  Write-Host "Suite C1 passed: real version-stamped upgrade $PreviousTestVersion -> $ExpectedVersion cleared delayed auto-start, restored Library Users Modify ACL, and preserved all $($sentinelFiles.Count) ProgramData files byte-for-byte."

  # =========================================================================
  # C2. Same-Version Idempotent Reinstall
  # =========================================================================
  Write-Host "=== Suite C2: Same-Version Idempotent Reinstall ($ExpectedVersion -> $ExpectedVersion) ==="
  $sameVerRes = Invoke-SilentExecutable -ExePath $InstallerExe -LogName 'suite-c2-same-version.log'
  if ($sameVerRes.exitCode -ne 0) {
    Dump-InstallerDiagnostics 'Suite C2 same-version reinstall failed'
    Fail "Suite C2 same-version reinstall failed with exit code $($sameVerRes.exitCode)."
  }
  Assert-ArpEntry -ExpectedVer $ExpectedVersion -Context 'Suite C2'
  $null = Assert-ServiceInstalledAndRunning -Context 'Suite C2'
  Assert-ServiceAutoStartAndRecoveryConfig -Context 'Suite C2'
  Assert-FirewallSinglePrivateRule -ExpectedPort 3000 -Context 'Suite C2'
  Assert-HkcuTrayStartup -Context 'Suite C2'
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $ExpectedVersion -Context 'Suite C2'
  Assert-FileHashesUnchanged -BeforeMap $beforeUpgradeHashes -Context 'Suite C2'
  Write-Host 'Suite C2 passed: same-version reinstall is idempotent with zero duplicates and intact data.'

  # =========================================================================
  # E1. Edge Case: Upgrade While Service Is Stopped
  # =========================================================================
  Write-Host '=== Suite E1: Upgrade While Service Is Stopped ==='
  $stopScript = Join-Path $Script:InstallDir 'service\stop-service.ps1'
  $global:LASTEXITCODE = 0
  $stopOut = @(& $stopScript -PackageDir $Script:InstallDir 2>&1)
  if ($LASTEXITCODE -ne 0) {
    Fail "[Suite E1] Failed to stop service before stopped-service upgrade test: $($stopOut -join ' ')"
  }
  $stoppedUpgRes = Invoke-SilentExecutable -ExePath $InstallerExe -LogName 'suite-e1-stopped-upgrade.log'
  if ($stoppedUpgRes.exitCode -ne 0) {
    Dump-InstallerDiagnostics 'Suite E1 stopped-service upgrade failed'
    Fail "Suite E1 stopped-service upgrade failed with exit code $($stoppedUpgRes.exitCode)."
  }
  $null = Assert-ServiceInstalledAndRunning -Context 'Suite E1'
  Assert-FirewallSinglePrivateRule -ExpectedPort 3000 -Context 'Suite E1'
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $ExpectedVersion -Context 'Suite E1'
  $null = Assert-TrayPipeProbeHealthy -Context 'Suite E1'
  Assert-FileHashesUnchanged -BeforeMap $beforeUpgradeHashes -Context 'Suite E1'
  Write-Host 'Suite E1 passed: upgrade from Stopped service state succeeded and restarted cleanly.'

  # =========================================================================
  # D. Silent Uninstall + ProgramData Survival + Reinstall Reuses Data
  # =========================================================================
  Write-Host '=== Suite D: Silent Uninstall + ProgramData Survival + Reinstall ==='
  $uninstExe = Join-Path $Script:InstallDir 'unins000.exe'
  $uninstRes = Invoke-SilentExecutable -ExePath $uninstExe -LogName 'suite-d-uninstall.log'
  if ($uninstRes.exitCode -ne 0) {
    Dump-InstallerDiagnostics 'Suite D silent uninstall failed'
    Fail "Suite D silent uninstall failed with exit code $($uninstRes.exitCode)."
  }
  $null = Wait-DirectoryRemoved -DirPath $Script:InstallDir -TimeoutSec 15

  Assert-NoServiceInstalled -Context 'Suite D (post-uninstall)'
  Assert-NoHkcuTrayStartup -Context 'Suite D (post-uninstall)'
  Assert-NoFirewallRule -Context 'Suite D (post-uninstall)'
  Assert-NoArpEntry -Context 'Suite D (post-uninstall)'
  Assert-NoOrphanInstallProcesses -Context 'Suite D (post-uninstall)'
  if (Test-Path -LiteralPath $Script:InstallDir) {
    $leftovers = @(Get-ChildItem -LiteralPath $Script:InstallDir -Recurse -Force -ErrorAction SilentlyContinue)
    if ($leftovers.Count -gt 0) {
      Fail "[Suite D] Program Files install directory was not cleanly removed: $($leftovers[0].FullName)"
    }
  }
  Assert-FileHashesUnchanged -BeforeMap $beforeUpgradeHashes -Context 'Suite D (post-uninstall ProgramData survival)'

  # Reinstall after uninstall and confirm preserved data is reused intact
  $reinstallRes = Invoke-SilentExecutable -ExePath $InstallerExe -LogName 'suite-d-reinstall.log'
  if ($reinstallRes.exitCode -ne 0) {
    Dump-InstallerDiagnostics 'Suite D reinstall after uninstall failed'
    Fail "Suite D reinstall after uninstall failed with exit code $($reinstallRes.exitCode)."
  }
  Assert-ArpEntry -ExpectedVer $ExpectedVersion -Context 'Suite D (reinstall)'
  $null = Assert-ServiceInstalledAndRunning -Context 'Suite D (reinstall)'
  Assert-FirewallSinglePrivateRule -ExpectedPort 3000 -Context 'Suite D (reinstall)'
  Assert-HkcuTrayStartup -Context 'Suite D (reinstall)'
  Assert-HttpAndWsHealthy -Port 3000 -ExpectedVer $ExpectedVersion -Context 'Suite D (reinstall)'
  $null = Assert-TrayPipeProbeHealthy -Context 'Suite D (reinstall)'
  Assert-FileHashesUnchanged -BeforeMap $beforeUpgradeHashes -Context 'Suite D (reinstall)'
  Write-Host 'Suite D passed: uninstall cleaned binaries/service/tray/firewall while preserving ProgramData byte-for-byte, and reinstall reused it.'

  # =========================================================================
  # E2. Edge Case: Failure Visibility When Configured Port Is Occupied
  # =========================================================================
  Write-Host '=== Suite E2: Failure Visibility on Occupied Port ==='
  $preE2Uninst = Invoke-SilentExecutable -ExePath (Join-Path $Script:InstallDir 'unins000.exe') -LogName 'suite-e2-pre-uninstall.log'
  if ($preE2Uninst.exitCode -ne 0) {
    Fail "Suite E2 pre-uninstall failed with exit code $($preE2Uninst.exitCode)."
  }
  $null = Wait-DirectoryRemoved -DirPath $Script:InstallDir -TimeoutSec 15

  $tcpBlocker = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 3000)
  $tcpBlocker.Start()
  try {
    $blockedRes = Invoke-SilentExecutable -ExePath $InstallerExe -LogName 'suite-e2-occupied-port.log'
    if ($blockedRes.exitCode -eq 0) {
      Dump-InstallerDiagnostics 'Suite E2 expected non-zero exit on occupied port 3000'
      Fail 'Suite E2 failed: installer silently exited 0 even though TCP port 3000 was already occupied.'
    }
    Assert-NoServiceInstalled -Context 'Suite E2 (after occupied-port failure)'
    Assert-NoFirewallRule -Context 'Suite E2 (after occupied-port failure)'
    Assert-FileHashesUnchanged -BeforeMap $beforeUpgradeHashes -Context 'Suite E2 (ProgramData preserved on failure)'
    Write-Host "Suite E2 passed: installer surfaced occupied-port failure visibly (exit $($blockedRes.exitCode)) with zero partial service/firewall leftovers and preserved ProgramData."
  } finally {
    if ($null -ne $tcpBlocker) {
      try { $tcpBlocker.Stop() } catch { }
      $tcpBlocker = $null
    }
  }

  $summary = [ordered]@{
    ok = $true
    installerExe = $InstallerExe
    version = $ExpectedVersion
    previousTestVersion = $PreviousTestVersion
    suites = [ordered]@{
      cleanSilentInstall = 'PASS'
      libraryUsersModifyAndDataLocked = 'PASS (unprivileged standard user writes Library & subfolders; denied data/run/config.json)'
      scmAutoStartAndRecoveryConfig = 'PASS (AUTO_START + LocalService + RESTART; reboot itself is manual-only)'
      binaryVersionConsistency = "PASS (ARP + Tray + PipeHost + HTTP /api/config = $ExpectedVersion)"
      trayHeadlessPipeProbe = 'PASS (no interactive GUI tested)'
      serviceSurvivesTrayExit = 'PASS (service PID unchanged and HTTP/WS/Pipe healthy)'
      trayWhileServiceStopped = 'PASS'
      trayBeforeReadinessAndReconnect = 'PASS'
      versionStampedUpgradeWhileRunning = "PASS ($PreviousTestVersion -> $ExpectedVersion, $($sentinelFiles.Count) ProgramData files SHA-256 unchanged)"
      sameVersionIdempotency = "PASS ($ExpectedVersion -> $ExpectedVersion)"
      stoppedServiceUpgrade = 'PASS'
      uninstallAndProgramDataSurvival = 'PASS (zero orphan processes, zero registry/firewall/service leftovers)'
      reinstallReusesData = 'PASS'
      occupiedPortFailureVisibility = 'PASS'
    }
    manualOnlyNotVerifiedInCi = [ordered]@{
      windowsRebootAutoStart = 'NOT_TESTED_IN_CI (manual required: see docs/MANUAL-TRAY-CHECKLIST.md)'
      secondDeviceLanAccess = 'NOT_TESTED_IN_CI (manual required: see docs/MANUAL-TRAY-CHECKLIST.md)'
      interactiveTrayGui = 'NOT_TESTED_IN_CI (manual required: see docs/MANUAL-TRAY-CHECKLIST.md)'
    }
  }
  Write-Output ($summary | ConvertTo-Json -Depth 5)
} finally {
  if ($null -ne $tcpBlocker) {
    try { $tcpBlocker.Stop() } catch { }
  }
  # Leave runner clean after installer test suite
  if (Test-Path -LiteralPath (Join-Path $Script:InstallDir 'unins000.exe') -PathType Leaf) {
    try {
      $null = Invoke-SilentExecutable -ExePath (Join-Path $Script:InstallDir 'unins000.exe') -LogName 'final-cleanup-uninstall.log'
    } catch { }
  }
  if (Test-Path -LiteralPath $Script:ProgramDataDir) {
    Remove-Item -LiteralPath $Script:ProgramDataDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $Script:LogScratchDir) {
    Remove-Item -LiteralPath $Script:LogScratchDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
