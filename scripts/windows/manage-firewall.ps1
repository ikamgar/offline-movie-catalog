[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('ensure', 'remove', 'status')]
  [string]$Action,
  [string]$PackageDir = '',
  [string]$RuleName = 'MovieCatalog-Private-LAN',
  [int]$Port = 0
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'service-common.ps1')

if ($env:OS -ne 'Windows_NT') {
  Fail 'manage-firewall.ps1 requires Windows.'
}

if ([string]::IsNullOrWhiteSpace($RuleName)) {
  Fail 'Firewall RuleName cannot be empty.'
}

function Resolve-StrictConfiguredPort([string]$PkgDir, [int]$OverridePort) {
  if ($OverridePort -gt 0) {
    if ($OverridePort -lt 1 -or $OverridePort -gt 65535) {
      Fail "Invalid -Port value '$OverridePort'. Port must be an integer between 1 and 65535."
    }
    return $OverridePort
  }

  $paths = Resolve-PackagePaths -PackageDir $PkgDir
  $printUrlsJs = Join-Path $paths.AppDir 'scripts\print-urls.js'
  if (-not (Test-Path -LiteralPath $printUrlsJs -PathType Leaf)) {
    Fail "Cannot determine configured port: missing $printUrlsJs"
  }

  $xmlSettings = Read-ServiceXmlSettings -ServiceXmlPath $paths.ServiceXml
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
    } else {
      $env:CONFIG_PATH = Join-Path $env:ProgramData 'MovieCatalog\config.json'
    }

    Push-Location $paths.AppDir
    try {
      $outputLines = @(& $paths.RuntimeNode 'scripts\print-urls.js' '--port-only' 2>&1)
      $nodeExit = $LASTEXITCODE
      $joined = (($outputLines | ForEach-Object { [string]$_ }) -join "`n").Trim()
      if ($nodeExit -ne 0) {
        Fail "Unable to determine configured MovieCatalog port from '$($env:CONFIG_PATH)' (exit $nodeExit): $joined"
      }
      $nonEmpty = @($outputLines | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
      if ($nonEmpty.Count -eq 0) {
        Fail "Unable to determine configured MovieCatalog port: print-urls.js returned empty output."
      }
      $rawPort = ([string]$nonEmpty[$nonEmpty.Count - 1]).Trim()
      $parsed = 0
      if (-not [int]::TryParse($rawPort, [ref]$parsed) -or $parsed -lt 1 -or $parsed -gt 65535) {
        Fail "Unable to determine configured MovieCatalog port: unexpected port value '$rawPort'."
      }
      return $parsed
    } finally {
      Pop-Location
    }
  } finally {
    if ($null -ne $prevPort) { $env:PORT = $prevPort } else { Remove-Item Env:PORT -ErrorAction SilentlyContinue }
    if ($null -ne $prevCfg) { $env:CONFIG_PATH = $prevCfg } else { Remove-Item Env:CONFIG_PATH -ErrorAction SilentlyContinue }
  }
}

function Get-OwnedFirewallRules([string]$TargetName) {
  $byName = @(Get-NetFirewallRule -Name $TargetName -ErrorAction SilentlyContinue)
  $byDisplay = @(Get-NetFirewallRule -DisplayName $TargetName -ErrorAction SilentlyContinue)
  $seen = @{}
  $combined = @()
  foreach ($r in @($byName + $byDisplay)) {
    if ($null -eq $r) { continue }
    $key = [string]$r.InstanceID
    if ([string]::IsNullOrWhiteSpace($key)) {
      $key = [string]$r.Name + '|' + [string]$r.DisplayName
    }
    if (-not $seen.ContainsKey($key)) {
      $seen[$key] = $true
      $combined += $r
    }
  }
  return ,$combined
}

function Convert-FirewallRuleSummary($Rule) {
  $pf = $Rule | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue
  $proto = if ($null -ne $pf) { [string]$pf.Protocol } else { '' }
  $localPort = if ($null -ne $pf) { [string]$pf.LocalPort } else { '' }
  return [ordered]@{
    name = [string]$Rule.Name
    displayName = [string]$Rule.DisplayName
    direction = [string]$Rule.Direction
    action = [string]$Rule.Action
    profile = [string]$Rule.Profile
    enabled = [string]$Rule.Enabled
    protocol = $proto
    localPort = $localPort
  }
}

switch ($Action) {
  'status' {
    $rules = Get-OwnedFirewallRules -TargetName $RuleName
    $summaries = @($rules | ForEach-Object { Convert-FirewallRuleSummary $_ })
    $result = [ordered]@{
      ok = $true
      action = 'status'
      ruleName = $RuleName
      exists = ($summaries.Count -gt 0)
      count = $summaries.Count
      rules = $summaries
    }
    Write-Output ($result | ConvertTo-Json -Depth 5)
    exit 0
  }

  'remove' {
    Assert-Administrator 'manage-firewall.ps1 -Action remove'
    $existing = Get-OwnedFirewallRules -TargetName $RuleName
    $removedCount = 0
    foreach ($rule in $existing) {
      Remove-NetFirewallRule -Name $rule.Name -ErrorAction Stop
      $removedCount += 1
    }
    $remaining = Get-OwnedFirewallRules -TargetName $RuleName
    if ($remaining.Count -gt 0) {
      Fail "Failed to remove Windows Firewall rule '$RuleName': $($remaining.Count) matching rule(s) still present."
    }
    $result = [ordered]@{
      ok = $true
      action = if ($removedCount -gt 0) { 'removed' } else { 'already-absent' }
      ruleName = $RuleName
      removedCount = $removedCount
      remainingCount = 0
    }
    Write-Output ($result | ConvertTo-Json -Depth 4)
    exit 0
  }

  'ensure' {
    Assert-Administrator 'manage-firewall.ps1 -Action ensure'
    $resolvedPort = Resolve-StrictConfiguredPort -PkgDir $PackageDir -OverridePort $Port

    # Remove only our own prior/duplicate rules before recreating one canonical Private-only rule.
    $existing = Get-OwnedFirewallRules -TargetName $RuleName
    $hadExisting = ($existing.Count -gt 0)
    foreach ($rule in $existing) {
      Remove-NetFirewallRule -Name $rule.Name -ErrorAction Stop
    }

    $null = New-NetFirewallRule `
      -Name $RuleName `
      -DisplayName $RuleName `
      -Description 'Allow inbound LAN HTTP/WebSocket traffic for MovieCatalog on Private networks only.' `
      -Direction Inbound `
      -Action Allow `
      -Protocol TCP `
      -LocalPort ([string]$resolvedPort) `
      -Profile Private `
      -Enabled True `
      -ErrorAction Stop

    $verified = Get-OwnedFirewallRules -TargetName $RuleName
    if ($verified.Count -ne 1) {
      Fail "Expected exactly 1 Windows Firewall rule named '$RuleName' after ensure, found $($verified.Count)."
    }

    $summary = Convert-FirewallRuleSummary $verified[0]
    if ($summary.direction -ne 'Inbound' -or
        $summary.action -ne 'Allow' -or
        $summary.enabled -ne 'True' -or
        $summary.profile -ne 'Private' -or
        $summary.protocol -ne 'TCP' -or
        $summary.localPort -ne [string]$resolvedPort) {
      Fail "Windows Firewall rule '$RuleName' verification mismatch: $($summary | ConvertTo-Json -Compress)"
    }

    $result = [ordered]@{
      ok = $true
      action = if ($hadExisting) { 'updated' } else { 'created' }
      ruleName = $RuleName
      port = $resolvedPort
      rule = $summary
    }
    Write-Output ($result | ConvertTo-Json -Depth 5)
    exit 0
  }
}
