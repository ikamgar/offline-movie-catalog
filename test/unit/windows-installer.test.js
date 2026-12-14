'use strict';
/**
 * Phase 4 — Windows Inno Setup Installer contract & invariant unit tests.
 * Verifies:
 *  - Inno Setup script (MovieCatalog.iss) AppId, x64os, {autopf}, no LicenseFile,
 *    no internet downloads, silent-safe MsgBox guards, original-user HKCU tray registration,
 *    and upgrade/uninstall/rollback lifecycle hooks.
 *  - Pinned Inno Setup 6.4.3 version, official jrsoftware/issrc release URL, and SHA-256
 *    consistency across build-installer.ps1, test-installer.ps1, and windows-package.yml.
 *  - Dedicated Private-only Windows Firewall helper (manage-firewall.ps1) with strict port resolution.
 *  - Offline installer-actions.ps1 lifecycle orchestrator reusing existing Phase 2/3 scripts,
 *    PowerShell 5.1/7 compatibility, ProgramData preservation, and safe process handling.
 *  - Packaging, CI workflow, test-installer.ps1, and README.md documentation contracts.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('child_process');
const { promisify } = require('util');
const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocketServer = require('../../server/realtime/ws-server');
const { stopAuthCleanup } = require('../../server/auth/auth');

const execFileAsync = promisify(execFile);

const REPO = path.join(__dirname, '..', '..');
const PINNED_INNO_VERSION = '6.4.3';
const PINNED_INNO_SHA256 = 'f3c42116542c4cc57263c5ba6c4feabfc49fe771f2f98a79d2f7628b8762723b';
const EXPECTED_APP_ID = '{B7E4F3D2-8A19-4C6E-9F52-3D4A7C8E1B20}';
const EXPECTED_FIREWALL_RULE = 'MovieCatalog-Private-LAN';

function readRepoFile(...segments) {
  return fs.readFileSync(path.join(REPO, ...segments), 'utf8');
}

describe('Phase 4 - Windows Inno Setup Installer Contracts', () => {
  it('MovieCatalog.iss enforces stable AppId, x64os, {autopf}, no LicenseFile, silent guards, and HKCU original-user tray registration', () => {
    const iss = readRepoFile('scripts', 'windows', 'MovieCatalog.iss');
    const pkg = JSON.parse(readRepoFile('package.json'));

    // Stable AppId and 64-bit Program Files targeting
    assert.ok(iss.includes(`AppId={${EXPECTED_APP_ID}`), 'AppId must be escaped stable GUID');
    assert.ok(iss.includes('ArchitecturesAllowed=x64os'));
    assert.ok(iss.includes('ArchitecturesInstallIn64BitMode=x64os'));
    assert.ok(iss.includes('DefaultDirName={autopf}\\{#AppNameValue}'));
    assert.ok(iss.includes('UsePreviousAppDir=yes'));
    assert.ok(iss.includes('PrivilegesRequired=admin'));
    assert.ok(iss.includes('#ifndef AppVersion'), 'AppVersion must come from build script / package.json, not hardcoded');
    assert.equal(iss.includes(`AppVersion=${pkg.version}`), false, 'AppVersion must not be hardcoded in .iss');

    // No license page because repository has no repo-level license (package.json is UNLICENSED)
    assert.equal(pkg.license, 'UNLICENSED');
    assert.equal(/^\s*LicenseFile\s*=/m.test(iss), false, 'MovieCatalog.iss must not configure a LicenseFile page');

    // No internet downloads during install
    assert.equal(/CreateDownloadPage|DownloadTemporaryFile|https?:\/\//i.test(iss), false, 'MovieCatalog.iss must never download anything during install');

    // Required messaging & lifecycle hooks
    for (const fragment of [
      'MovieCatalogService',
      'System Tray companion',
      'Private networks only',
      '%%ProgramData%%\\MovieCatalog',
      'PrepareToInstall',
      'CurStepChanged',
      'GetCustomSetupExitCode',
      'CurUninstallStepChanged',
      'ExecAsOriginalUser',
      'tray\\install-tray-startup.ps1',
      'service\\installer-actions.ps1',
      'post-install.log',
      'RunPowerShellLogged',
      'skipifsilent'
    ]) {
      assert.ok(iss.includes(fragment), `MovieCatalog.iss missing required fragment: ${fragment}`);
    }

    // Every MsgBox call must be guarded against silent mode
    const lines = iss.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/\bMsgBox\s*\(/.test(line)) {
        const prev = lines[idx - 1] || '';
        assert.ok(
          /not\s+(WizardSilent|UninstallSilent)/i.test(prev) || /not\s+(WizardSilent|UninstallSilent)/i.test(line),
          `Unconditional MsgBox at MovieCatalog.iss:${idx + 1} would hang silent installs`
        );
      }
    });
  });

  it('pins Inno Setup 6.4.3 and verified official SHA-256 consistently across build script, test script, and CI workflow', () => {
    const buildPs1 = readRepoFile('scripts', 'windows', 'build-installer.ps1');
    const testPs1 = readRepoFile('scripts', 'windows', 'test-installer.ps1');
    const workflow = readRepoFile('.github', 'workflows', 'windows-package.yml');

    for (const [name, content] of [
      ['build-installer.ps1', buildPs1],
      ['test-installer.ps1', testPs1],
      ['windows-package.yml', workflow]
    ]) {
      assert.ok(content.includes(PINNED_INNO_VERSION), `${name} must pin Inno Setup ${PINNED_INNO_VERSION}`);
      assert.ok(content.includes(PINNED_INNO_SHA256), `${name} must pin Inno Setup SHA-256 ${PINNED_INNO_SHA256}`);
    }

    assert.ok(buildPs1.includes('https://github.com/jrsoftware/issrc/releases/download/$innoTag/innosetup-$InnoVersion.exe'));
    assert.ok(buildPs1.includes('MovieCatalog-Setup-x64'));
    assert.ok(buildPs1.includes('package.json'));
    assert.ok(buildPs1.includes('FileVersionInfo'));
  });

  it('manage-firewall.ps1 manages only MovieCatalog-Private-LAN on Private profile with strict port resolution', () => {
    const fw = readRepoFile('scripts', 'windows', 'manage-firewall.ps1');

    assert.ok(fw.includes(`RuleName = '${EXPECTED_FIREWALL_RULE}'`));
    assert.ok(fw.includes('-Direction Inbound'));
    assert.ok(fw.includes('-Action Allow'));
    assert.ok(fw.includes('-Protocol TCP'));
    assert.ok(fw.includes('-Profile Private'));
    assert.ok(fw.includes("'scripts\\print-urls.js', '--port-only'"));
    assert.ok(fw.includes('Invoke-NativeCommand'));
    assert.ok(fw.includes('Unable to determine configured MovieCatalog port'));
    assert.equal(/-Profile\s+(Public|Domain|Any)/i.test(fw), false, 'manage-firewall.ps1 must NEVER allow Public, Domain, or Any profile');
    assert.equal(/return\s+3000\b/.test(fw), false, 'manage-firewall.ps1 must never silently fall back to port 3000 on resolution error');
  });

  it('installer-actions.ps1 reuses existing service/tray scripts, preserves ProgramData, and stays PowerShell 5.1/7 compatible', () => {
    const actions = readRepoFile('scripts', 'windows', 'installer-actions.ps1');

    for (const required of [
      'service-common.ps1',
      'install-service.ps1',
      'start-service.ps1',
      'stop-service.ps1',
      'uninstall-service.ps1',
      'manage-firewall.ps1',
      'uninstall-tray-startup.ps1',
      'Is64BitOperatingSystem',
      'Assert-NoForeignServiceCollision',
      'Test-TcpPortInUse',
      'Wait-HttpConfigReady',
      'Wait-TrayPipeReady',
      'System.Diagnostics.ProcessStartInfo',
      '--verify-startup',
      '$global:LASTEXITCODE = 0',
      '[Console]::Error.WriteLine',
      'Unhandled failure in installer-actions.ps1'
    ]) {
      assert.ok(actions.includes(required), `installer-actions.ps1 missing required contract: ${required}`);
    }

    assert.equal(actions.includes('Write-Error $Message'), false, 'Write-ActionLog must not call Write-Error (aborts catch/rollback under ErrorActionPreference=Stop)');
    assert.equal(actions.includes('RuntimeInformation]::OSArchitecture'), false, 'installer-actions.ps1 must remain Windows PowerShell 5.1 compatible');
    assert.equal(/Remove-Item[^\r\n]*ProgramData/i.test(actions), false, 'installer-actions.ps1 must NEVER delete %ProgramData%\\MovieCatalog');
    assert.equal(/taskkill\s+\/IM\s+node\.exe/i.test(actions), false, 'installer-actions.ps1 must never blanket-kill node.exe');

    const svcCommon = readRepoFile('scripts', 'windows', 'service-common.ps1');
    const installSvc = readRepoFile('scripts', 'windows', 'install-service.ps1');
    const fw = readRepoFile('scripts', 'windows', 'manage-firewall.ps1');
    const iss = readRepoFile('scripts', 'windows', 'MovieCatalog.iss');
    assert.ok(svcCommon.includes('function Invoke-NativeCommand'), 'service-common.ps1 must define PowerShell 5.1-safe Invoke-NativeCommand');
    assert.ok(svcCommon.includes('function Get-FileSha256Lower'), 'service-common.ps1 must define .NET SHA-256 helper');
    assert.ok(svcCommon.includes('function Set-HardenedAcl'), 'service-common.ps1 must define Set-HardenedAcl helper');
    assert.ok(svcCommon.includes('/inheritance:r'), 'Set-HardenedAcl must break default ProgramData inheritance');
    assert.ok(svcCommon.includes("'/remove:g', '*S-1-5-32-545'"), 'Set-HardenedAcl must support recursive BUILTIN\\Users ACE removal');
    assert.ok(svcCommon.includes('System.Security.Cryptography.SHA256'), 'service-common.ps1 must compute SHA-256 via .NET without relying on Get-FileHash autoload');
    assert.ok(svcCommon.includes("(?i)^(.+?\\.exe)(?:\\s|$)"), 'Extract-ServiceExecutablePath must handle unquoted paths with spaces');
    assert.ok(installSvc.includes('Set-HardenedAcl -Path $ProgramDataRoot'), 'install-service.ps1 must harden ProgramData root ACL');
    assert.ok(installSvc.includes('-RemoveUsersRecursive'), 'install-service.ps1 must remove BUILTIN\\Users ACEs from locked data/run directories');
    assert.ok(installSvc.includes("'*S-1-5-18:(OI)(CI)(F)'"), 'install-service.ps1 must preserve SYSTEM full control');
    assert.ok(installSvc.includes("'*S-1-5-32-544:(OI)(CI)(F)'"), 'install-service.ps1 must preserve Administrators full control');
    assert.ok(installSvc.includes('<startarguments>"%BASE%\\..\\app\\server.js"</startarguments>'), 'install-service.ps1 must quote server.js for Program Files spaces');
    assert.ok(installSvc.includes('<stoparguments>"%BASE%\\..\\app\\scripts\\stop-service.js"</stoparguments>'), 'install-service.ps1 must quote stop-service.js for Program Files spaces');
    assert.ok(fw.includes('Import-Module -Name NetSecurity'), 'manage-firewall.ps1 must explicitly import NetSecurity');
    assert.ok(actions.includes('System.Net.HttpWebRequest'), 'installer-actions.ps1 must use .NET HttpWebRequest for HTTP readiness polling');
    assert.ok(iss.includes('set PSModulePath=&'), 'MovieCatalog.iss must clear inherited PSModulePath before invoking Windows PowerShell 5.1');

    // None of the scripts executed under Windows PowerShell 5.1 from the installer may rely on Get-FileHash autoloading
    for (const psScript of [
      'service-common.ps1',
      'install-service.ps1',
      'start-service.ps1',
      'stop-service.ps1',
      'uninstall-service.ps1',
      'manage-firewall.ps1',
      'installer-actions.ps1',
      'install-tray-startup.ps1',
      'uninstall-tray-startup.ps1'
    ]) {
      const text = readRepoFile('scripts', 'windows', psScript);
      assert.equal(/\bGet-FileHash\b/.test(text), false, `${psScript} must use .NET SHA-256 helper instead of Get-FileHash`);
    }
  });

  it('staging, verification, CI workflow, test-installer.ps1, and README.md cover all Phase 4 deliverables without weakening Phase 1-3 checks', () => {
    const pkg = JSON.parse(readRepoFile('package.json'));
    const prepare = readRepoFile('scripts', 'windows', 'prepare-package.ps1');
    const verify = readRepoFile('scripts', 'windows', 'verify-package.ps1');
    const testInstaller = readRepoFile('scripts', 'windows', 'test-installer.ps1');
    const workflow = readRepoFile('.github', 'workflows', 'windows-package.yml');
    const readme = readRepoFile('README.md');

    // Staging & verification include new installer helper scripts
    for (const script of ['manage-firewall.ps1', 'installer-actions.ps1']) {
      assert.ok(prepare.includes(script), `prepare-package.ps1 must stage ${script}`);
      assert.ok(verify.includes(script), `verify-package.ps1 must verify ${script}`);
    }

    // CI workflow preserves all Phase 1-3 steps and adds Phase 4/5 dynamic version + build + test + artifact upload without continue-on-error or GitHub Releases
    for (const step of [
      'npm run lint',
      'npm test',
      'dotnet test windows/MovieCatalog.sln -c Release',
      'APP_VERSION=',
      'prepare-package.ps1',
      'verify-package.ps1',
      'smoke-test.ps1',
      'test-service-lifecycle.ps1',
      'test-tray-integration.ps1',
      'MovieCatalog-v${{ env.APP_VERSION }}-windows-x64-package',
      'build-installer.ps1',
      'test-installer.ps1',
      'MovieCatalog-v${{ env.APP_VERSION }}-windows-x64-setup',
      'MovieCatalog-Setup-x64.exe',
      'MovieCatalog-Setup-x64.exe.sha256'
    ]) {
      assert.ok(workflow.includes(step), `windows-package.yml missing required step/artifact: ${step}`);
    }
    assert.equal(workflow.includes(`v${pkg.version}`), false, 'windows-package.yml must derive version dynamically from package.json rather than hardcoding it');
    assert.equal(/continue-on-error\s*:\s*true/i.test(workflow), false, 'windows-package.yml must not use continue-on-error: true');
    assert.equal(/gh release|softprops\/action-gh-release|create-release/i.test(workflow), false, 'windows-package.yml must not create GitHub Releases in Phase 4');

    // test-installer.ps1 covers Suites A, B, C1 (real version-stamped upgrade), C2 (same-version idempotency), D, E1, E2
    for (const check of [
      EXPECTED_APP_ID,
      EXPECTED_FIREWALL_RULE,
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      'Suite A: Clean Silent Install',
      'Suite B: Installed Tray Headless Probe',
      'Suite C1: Real Version-Stamped Previous Build Upgrade',
      'Suite C2: Same-Version Idempotent Reinstall',
      'Suite E1: Upgrade While Service Is Stopped',
      'Suite D: Silent Uninstall + ProgramData Survival + Reinstall',
      'Suite E2: Failure Visibility on Occupied Port',
      'Wait-DirectoryRemoved',
      'Assert-FileHashesUnchanged',
      'Assert-NarrowAcls',
      'post-install.log'
    ]) {
      assert.ok(testInstaller.includes(check), `test-installer.ps1 missing required suite/assertion: ${check}`);
    }

    // README documents Windows installer behavior and separate-admin-account UAC caveat
    for (const docFragment of [
      'MovieCatalog-Setup-x64.exe',
      'MovieCatalogService',
      'MovieCatalog-Private-LAN',
      'MovieCatalogTray',
      'ExecAsOriginalUser',
      '%ProgramData%\\MovieCatalog',
      '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'
    ]) {
      assert.ok(readme.includes(docFragment), `README.md missing Windows installer documentation for: ${docFragment}`);
    }
  });

  it('test-installer.ps1 WebSocket probe completes hello -> hello:ack against real WebSocketServer and prints full diagnostics on failure', async () => {
    const testInstaller = readRepoFile('scripts', 'windows', 'test-installer.ps1');

    // Verify diagnostics capture service status, HTTP summary, and log tails on HTTP/WS failure
    assert.ok(testInstaller.includes('Service Status: Name='), 'Dump-InstallerDiagnostics must print MovieCatalogService status');
    assert.ok(testInstaller.includes('Dump-InstallerDiagnostics "[$Context] HTTP readiness failed"'));
    assert.ok(testInstaller.includes('Dump-InstallerDiagnostics "[$Context] WebSocket probe failed"'));
    assert.ok(testInstaller.includes('Preceding HTTP probe result: $httpSummary'));

    // Extract the exact JS probe embedded in test-installer.ps1 and run it against a live WebSocketServer
    const match = testInstaller.match(/\$wsProbeScript\s*=\s*@"[\r\n]+([\s\S]*?)[\r\n]+"@/);
    assert.ok(match, 'Could not extract $wsProbeScript from test-installer.ps1');

    const httpServer = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    const stubOrders = {
      getAll: () => [],
      subscribe: () => () => {}
    };
    const wsServer = new WebSocketServer(httpServer, stubOrders);

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();

    try {
      const probeCode = match[1].replace(/\$Port\b/g, String(port));
      const { stdout } = await execFileAsync(process.execPath, ['-e', probeCode], {
        cwd: REPO,
        encoding: 'utf8',
        timeout: 10000
      });
      const ack = JSON.parse(stdout.trim());
      assert.equal(ack.type, 'hello:ack');
      assert.equal(ack.payload.role, 'customer');
      assert.equal(typeof ack.payload.protocol, 'number');
    } finally {
      wsServer.close();
      stopAuthCleanup();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });

  it('Phase 5: unifies version metadata from package.json across PipeHost, Tray, installer, and E2E verification', () => {
    const prepare = readRepoFile('scripts', 'windows', 'prepare-package.ps1');
    const verify = readRepoFile('scripts', 'windows', 'verify-package.ps1');
    const testInstaller = readRepoFile('scripts', 'windows', 'test-installer.ps1');

    for (const prop of [
      '-p:GenerateAssemblyInfo=true',
      '-p:Version=$appVersion',
      '-p:AssemblyVersion=$appVersionNumeric',
      '-p:FileVersion=$appVersionNumeric',
      '-p:InformationalVersion=$appVersion'
    ]) {
      const count = prepare.split(prop).length - 1;
      assert.equal(count, 2, `prepare-package.ps1 must pass ${prop} to both PipeHost and Tray builds (found ${count})`);
    }

    assert.ok(verify.includes('FileVersionInfo]::GetVersionInfo($PipeHostExe)'));
    assert.ok(verify.includes('FileVersionInfo]::GetVersionInfo($TrayExe)'));
    assert.ok(verify.includes('Version mismatch between staged app/package.json'));

    for (const e2eCheck of [
      'Assert-ServiceAutoStartAndRecoveryConfig',
      'Assert-BinaryVersionConsistency',
      'Assert-NoOrphanInstallProcesses',
      'Suite B2: Service Survives Tray Exit',
      'Suite E3 & E4: Recovery',
      'manualOnlyNotVerifiedInCi',
      'windowsRebootAutoStart',
      'secondDeviceLanAccess',
      "($qcText -match 'DELAYED')",
      'start= delayed-auto'
    ]) {
      assert.ok(testInstaller.includes(e2eCheck), `test-installer.ps1 missing Phase 5 E2E check: ${e2eCheck}`);
    }

    // Immediate (non-delayed) AUTO_START contracts across XML template, install-service.ps1, and service-common.ps1
    const svcXml = readRepoFile('scripts', 'windows', 'MovieCatalogService.xml');
    const installSvc = readRepoFile('scripts', 'windows', 'install-service.ps1');
    const svcCommon = readRepoFile('scripts', 'windows', 'service-common.ps1');
    assert.ok(svcXml.includes('<startmode>Automatic</startmode>'));
    assert.equal(/<delayedAutoStart\b/i.test(svcXml), false, 'MovieCatalogService.xml must not include <delayedAutoStart>');
    assert.ok(installSvc.includes('<startmode>Automatic</startmode>'));
    assert.equal(/<delayedAutoStart\b/i.test(installSvc), false, 'install-service.ps1 must not include <delayedAutoStart>');
    assert.ok(svcCommon.includes('function Set-MovieCatalogServiceImmediateAutoStart'), 'service-common.ps1 must define Set-MovieCatalogServiceImmediateAutoStart');
    assert.ok(svcCommon.includes("@('config', $ServiceName, 'start=', 'auto')"), 'Set-MovieCatalogServiceImmediateAutoStart must explicitly clear delayed auto-start via sc.exe config');
    assert.ok(svcCommon.includes('DelayedAutostart'), 'Set-MovieCatalogServiceImmediateAutoStart must clear registry DelayedAutostart when non-zero');
    assert.ok(installSvc.includes('Set-MovieCatalogServiceImmediateAutoStart'), 'install-service.ps1 must reconcile immediate AUTO_START on clean install and upgrade/reinstall');
  });

  it('Library folder grants BUILTIN\\Users Modify (OI)(CI)(M) while data, run, logs, and config.json stay locked down', () => {
    const installSvc = readRepoFile('scripts', 'windows', 'install-service.ps1');
    const testInstaller = readRepoFile('scripts', 'windows', 'test-installer.ps1');

    // Locked directories: ONLY $DataDir and $runDir use -RemoveUsersRecursive (NOT $LibraryPath)
    assert.ok(
      installSvc.includes('foreach ($lockedDir in @($DataDir, $runDir))'),
      'install-service.ps1 must restrict -RemoveUsersRecursive loop to $DataDir and $runDir only'
    );
    assert.equal(
      /@\([^)]*\$LibraryPath[^)]*\)/.test(installSvc.slice(installSvc.indexOf('Set-HardenedAcl -Path $ProgramDataRoot'))),
      false,
      'install-service.ps1 must not group $LibraryPath into a locked-down directory loop'
    );

    // Library explicitly grants SYSTEM Full, Administrators Full, LocalService Modify, and BUILTIN\Users Modify (OI)(CI)(M),
    // and applies both LocalService and BUILTIN\Users Modify recursively so upgrade/reinstall reconciles existing subfolders/files
    const libBlockIdx = installSvc.indexOf('Set-HardenedAcl -Path $LibraryPath');
    assert.ok(libBlockIdx > 0, 'install-service.ps1 must configure $LibraryPath ACLs explicitly');
    const logBlockIdx = installSvc.indexOf('Set-HardenedAcl -Path $LogDir');
    assert.ok(logBlockIdx > libBlockIdx, 'install-service.ps1 must keep $LogDir ACL configuration separate from $LibraryPath');
    const libBlock = installSvc.slice(libBlockIdx, logBlockIdx);
    for (const required of [
      "'*S-1-5-18:(OI)(CI)(F)'",
      "'*S-1-5-32-544:(OI)(CI)(F)'",
      "'*S-1-5-19:(OI)(CI)(M)'",
      "'*S-1-5-32-545:(OI)(CI)(M)'",
      "Grant-LocalServiceAcl -Path $LibraryPath -Rights '(OI)(CI)(M)' -Tree",
      "Grant-BuiltinUsersAcl -Path $LibraryPath -Rights '(OI)(CI)(M)' -Tree"
    ]) {
      assert.ok(libBlock.includes(required), `install-service.ps1 $LibraryPath ACL block missing: ${required}`);
    }
    assert.equal(libBlock.includes('-RemoveUsersRecursive'), false, 'install-service.ps1 must NOT strip BUILTIN\\Users from $LibraryPath');

    // Logs remain BUILTIN\Users RX only; config.json remains BUILTIN\Users R only
    const logToConfig = installSvc.slice(logBlockIdx, installSvc.indexOf('$esc ='));
    assert.ok(logToConfig.includes("'*S-1-5-32-545:(OI)(CI)(RX)'"), 'logs directory must stay BUILTIN\\Users RX only');
    assert.ok(logToConfig.includes("'*S-1-5-32-545:(R)'"), 'config.json must stay BUILTIN\\Users Read only');

    // test-installer.ps1 verifies Library allows BUILTIN\Users Modify (not FullControl) + LocalService Modify,
    // keeps data/logs/run/config.json in protectedPaths denying Users write, runs live unprivileged write check,
    // and simulates pre-fix locked Library before Suite C1 upgrade to prove reconcile fixes existing installs.
    const narrowIdx = testInstaller.indexOf('function Assert-NarrowAcls');
    const unprivIdx = testInstaller.indexOf('function Assert-UnprivilegedLibraryWriteAndDataDenied');
    assert.ok(narrowIdx > 0 && unprivIdx > narrowIdx, 'test-installer.ps1 must define Assert-NarrowAcls and Assert-UnprivilegedLibraryWriteAndDataDenied');
    const narrowBlock = testInstaller.slice(narrowIdx, unprivIdx);
    const protectedListMatch = narrowBlock.match(/\$protectedPaths\s*=\s*@\([\s\S]*?\r?\n\s*\)/);
    assert.ok(protectedListMatch, 'Assert-NarrowAcls must define $protectedPaths');
    assert.equal(protectedListMatch[0].includes("'Library'"), false, 'Library must not be in $protectedPaths that forbid BUILTIN\\Users write');
    for (const locked of ["'data'", "'logs'", "'run'"]) {
      assert.ok(protectedListMatch[0].includes(locked), `$protectedPaths must still keep ${locked} locked against BUILTIN\\Users write`);
    }
    assert.ok(narrowBlock.includes("'config.json'"), 'Assert-NarrowAcls must still keep config.json locked against BUILTIN\\Users write');
    assert.ok(narrowBlock.includes("S-1-5-32-545") && narrowBlock.includes("S-1-5-19"), 'Assert-NarrowAcls must verify both BUILTIN\\Users and LocalService ACEs on Library');
    assert.ok(narrowBlock.includes('ContainerInherit') && narrowBlock.includes('ObjectInherit'), 'Assert-NarrowAcls must verify (OI)(CI) inheritance on Library');
    assert.ok(testInstaller.includes("Assert-UnprivilegedLibraryWriteAndDataDenied -Context 'Suite A'"), 'Suite A must run unprivileged Library write + data/run/config deny check');
    assert.ok(testInstaller.includes("icacls $libDirPre /remove:g '*S-1-5-32-545' /T /C"), 'Suite C1 must simulate pre-fix locked Library before upgrade');
    assert.ok(testInstaller.includes("Assert-UnprivilegedLibraryWriteAndDataDenied -Context 'Suite C1 (post-upgrade)' -ExistingSubdir $posterDir"), 'Suite C1 post-upgrade must verify unprivileged write into Library and existing subfolder');
  });

  it('Phase 5: release-windows.yml enforces strict tag gating, pinned SHA actions, single build, SHA-256 verification, and least-privilege publish permissions', () => {
    const rel = readRepoFile('.github', 'workflows', 'release-windows.yml');

    // Trigger & strict semver tag gating (rejects prerelease suffixes)
    assert.ok(rel.includes("- 'v*.*.*'"), 'release-windows.yml must trigger on v*.*.* tags');
    assert.ok(rel.includes('^v([0-9]+\\.[0-9]+\\.[0-9]+)$'), 'release-windows.yml must reject prerelease tags as stable');
    assert.ok(rel.includes('package.json'), 'release-windows.yml must verify tag matches package.json version');
    assert.ok(rel.includes('gh release view'), 'release-windows.yml must fail if release already exists');
    assert.ok(rel.includes('--verify-tag'), 'release-windows.yml must publish with gh release create --verify-tag');
    assert.equal(/continue-on-error\s*:\s*true/i.test(rel), false, 'release-windows.yml must never use continue-on-error: true');

    // Single installer build + SHA-256 verification before and after E2E + before publish
    const buildCalls = (rel.match(/build-installer\.ps1/g) || []).length;
    assert.equal(buildCalls, 1, 'release-windows.yml must build the installer exactly ONCE');
    assert.ok(rel.includes('test-installer.ps1'), 'release-windows.yml must run full E2E installer tests');
    assert.ok(rel.includes('sha256sum -c MovieCatalog-Setup-x64.exe.sha256'), 'publish-release must re-verify SHA-256 before publishing');

    // Least privilege: contents: write must appear ONLY once (on publish-release job)
    const writePerms = rel.match(/contents:\s*write/g) || [];
    assert.equal(writePerms.length, 1, 'contents: write must appear ONLY on the publish-release job');
    const publishIdx = rel.indexOf('publish-release:');
    const writeIdx = rel.indexOf('contents: write');
    assert.ok(publishIdx > 0 && writeIdx > publishIdx, 'contents: write must be scoped exclusively to publish-release');

    // Every GitHub Action `uses:` must be pinned to an immutable 40-char commit SHA
    const usesLines = rel.split(/\r?\n/).filter((l) => /^\s*uses:\s*/.test(l));
    assert.ok(usesLines.length >= 5, 'Expected at least 5 action uses: entries in release-windows.yml');
    for (const line of usesLines) {
      assert.match(line, /@[0-9a-f]{40}(\s+#.*)?$/, `Action must be pinned to a full 40-char commit SHA: ${line.trim()}`);
    }

    // Release notes must stay honest about unsigned status and include Get-FileHash verification
    assert.ok(rel.includes('Unsigned'), 'Release notes must transparently note unsigned status');
    assert.ok(rel.includes('Get-FileHash'), 'Release notes must provide Get-FileHash SHA-256 verification command');
  });

  it('Phase 5: manual Tray checklist and Persian user guide meet accuracy, safety, and initial NOT TESTED invariants', () => {
    const checklist = readRepoFile('docs', 'MANUAL-TRAY-CHECKLIST.md');
    const faGuide = readRepoFile('docs', 'WINDOWS-USER-GUIDE-FA.md');
    const readme = readRepoFile('README.md');

    // Manual checklist: M-01..M-13 all present and initialized strictly to NOT TESTED
    for (let i = 1; i <= 13; i++) {
      const id = `M-${String(i).padStart(2, '0')}`;
      assert.ok(checklist.includes(`**${id}**`), `MANUAL-TRAY-CHECKLIST.md missing row ${id}`);
    }
    const statusCells = checklist.split(/\r?\n/).filter((l) => /^\|\s*\*\*M-\d{2}\*\*/.test(l));
    assert.equal(statusCells.length, 13, 'Expected 13 checklist rows in MANUAL-TRAY-CHECKLIST.md');
    for (const row of statusCells) {
      assert.ok(row.includes('| `NOT TESTED` |'), `Checklist row must start as NOT TESTED: ${row}`);
      assert.equal(row.includes('| `PASS` |') || row.includes('| `FAIL` |'), false, `Checklist row must not be pre-marked PASS/FAIL: ${row}`);
    }

    // Persian guide: covers all required topics, exact ProgramData paths, quoted Program Files paths, honest SmartScreen/SHA-256
    for (const required of [
      'MovieCatalog-Setup-x64.exe',
      'Get-FileHash',
      'SmartScreen',
      'Unsigned',
      'MovieCatalogService',
      'MovieCatalog-Private-LAN',
      'MovieCatalog.Tray.exe',
      'Exit Tray',
      '"C:\\Program Files\\MovieCatalog"',
      '%ProgramData%\\MovieCatalog\\Library',
      '%ProgramData%\\MovieCatalog\\data\\orders.json',
      '%ProgramData%\\MovieCatalog\\data\\metadata.json',
      '%ProgramData%\\MovieCatalog\\data\\auth.json',
      '%ProgramData%\\MovieCatalog\\data\\backups',
      '%ProgramData%\\MovieCatalog\\data\\thumbs',
      '%ProgramData%\\MovieCatalog\\logs',
      '%ProgramData%\\MovieCatalog\\config.json',
      '%ProgramData%\\MovieCatalog\\run\\stop.request',
      'pre-install.log',
      'post-install.log',
      'uninstall.log'
    ]) {
      assert.ok(faGuide.includes(required), `WINDOWS-USER-GUIDE-FA.md missing required content: ${required}`);
    }

    // README links both Phase 5 docs
    assert.ok(readme.includes('docs/WINDOWS-USER-GUIDE-FA.md'));
    assert.ok(readme.includes('docs/MANUAL-TRAY-CHECKLIST.md'));
  });
});
