'use strict';
/**
 * Phase 3 — Windows System Tray & Service Pipe Bridge unit + contract tests.
 * Verifies:
 *  - resolveConfig pipeName / pipeHostExe defaults & env overrides
 *  - server/logger getLastDiagnostic() + getRecentLines() secret redaction & bounds
 *  - server/pipe-bridge.js stdio JSON-line bridge with a real spawned Node helper
 *    (get_status, get_diagnostics_summary, unknown command, malformed line resilience, clean EOF stop)
 *  - Static Windows Phase 3 security, SDDL, C# solution, packaging, and CI contracts
 */
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { resolveConfig } = require('../../server/config');
const logger = require('../../server/logger');
const { createPipeBridge } = require('../../server/pipe-bridge');

const REPO = path.join(__dirname, '..', '..');
const tmpDirs = [];

function makeTmpDir(prefix = 'mc-tray-bridge-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

after(() => {
  logger.disable();
  for (const dir of tmpDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('Phase 3 - Windows Tray Bridge & Security Contracts', () => {
  it('resolveConfig keeps pipeName empty by default and supports PIPE_NAME + PIPE_HOST_EXE overrides', () => {
    const rootDir = makeTmpDir('mc-pipe-cfg-');

    const defaults = resolveConfig({ env: {}, rootDir, existsSync: () => false });
    assert.equal(defaults.pipeName, '');
    assert.equal(defaults.pipeHostExe, path.join(rootDir, 'native', 'MovieCatalog.PipeHost.exe'));

    const overridden = resolveConfig({
      env: {
        PIPE_NAME: 'MovieCatalogServicePipe',
        PIPE_HOST_EXE: 'custom-native/PipeHost.exe'
      },
      rootDir,
      existsSync: () => false
    });
    assert.equal(overridden.pipeName, 'MovieCatalogServicePipe');
    assert.equal(overridden.pipeHostExe, path.join(rootDir, 'custom-native', 'PipeHost.exe'));
  });

  it('logger tracks sanitized lastWarning/lastError and bounded getRecentLines without leaking secrets', () => {
    const logDir = makeTmpDir('mc-logger-diag-');
    const fixedNow = () => new Date('2026-12-11T10:00:00.000Z');
    logger.init({ dir: logDir, now: fixedNow });

    try {
      logger.info('Booting server on port 3000 token=superSecret123');
      logger.warn('Failed auth attempt with Bearer abc.def.ghi and password=MyPass!');
      logger.error('Sync issue secret=HiddenKey999');

      const diag = logger.getLastDiagnostic();
      assert.ok(diag.lastWarning.includes('Bearer [redacted]'));
      assert.ok(diag.lastWarning.includes('password=[redacted]'));
      assert.equal(diag.lastWarning.includes('abc.def.ghi'), false);
      assert.equal(diag.lastWarning.includes('MyPass!'), false);

      assert.ok(diag.lastError.includes('secret=[redacted]'));
      assert.equal(diag.lastError.includes('HiddenKey999'), false);

      const recent = logger.getRecentLines(2, 8192);
      assert.equal(recent.length, 2);
      assert.equal(recent.join('\n').includes('superSecret123'), false);
      assert.equal(recent.join('\n').includes('MyPass!'), false);
      assert.equal(recent.join('\n').includes('HiddenKey999'), false);
    } finally {
      logger.disable();
    }
  });

  it('createPipeBridge is a safe no-op when PIPE_NAME or binary is absent, and forwards stderr/unexpected-exit warnings', async () => {
    const warnings = [];
    const bridgeNoPipe = createPipeBridge({
      pipeName: '',
      exePath: '/nonexistent/PipeHost.exe',
      warn: (m) => warnings.push(m)
    });
    assert.equal(bridgeNoPipe.start(), false);
    assert.equal(bridgeNoPipe.isRunning(), false);
    assert.equal(warnings.length, 0);
    await bridgeNoPipe.stop();

    const bridgeMissingExe = createPipeBridge({
      pipeName: 'MovieCatalogServicePipe',
      exePath: '/nonexistent/PipeHost.exe',
      existsSync: () => false,
      warn: (m) => warnings.push(m)
    });
    assert.equal(bridgeMissingExe.start(), false);
    assert.equal(bridgeMissingExe.isRunning(), false);
    assert.ok(warnings.some((w) => w.includes('PipeHost binary not found')));
    await bridgeMissingExe.stop();

    const dir = makeTmpDir('mc-pipehost-err-');
    const crashScript = path.join(dir, 'crash-pipehost.cjs');
    fs.writeFileSync(crashScript, `
      process.stderr.write('line-one-err\\nline-two-err\\n');
      process.exit(1);
    `, 'utf8');
    const crashWarnings = [];
    const crashBridge = createPipeBridge({
      pipeName: 'MovieCatalogServicePipe',
      exePath: crashScript,
      existsSync: () => true,
      spawn: (exe, _args, opts) => spawn(process.execPath, [exe], opts),
      warn: (m) => crashWarnings.push(m)
    });
    assert.equal(crashBridge.start(), true);
    const deadline = Date.now() + 5000;
    while (crashBridge.isRunning() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(crashWarnings.some((w) => w.includes('pipe-host: line-one-err')));
    assert.ok(crashWarnings.some((w) => w.includes('pipe-host: line-two-err')));
    assert.ok(crashWarnings.some((w) => w.includes('pipe-host exited unexpectedly')));
    await crashBridge.stop();
  });

  it('createPipeBridge exchanges allow-listed JSON commands over stdio with real child process and stops cleanly on EOF', async () => {
    const dir = makeTmpDir('mc-mock-pipehost-');
    const mockHostScript = path.join(dir, 'mock-pipehost.cjs');
    const resultsFile = path.join(dir, 'results.json');

    // Simulates MovieCatalog.PipeHost.exe stdio protocol: sends queries on stdout, receives replies on stdin, exits on EOF
    fs.writeFileSync(mockHostScript, `
      'use strict';
      const fs = require('fs');
      const readline = require('readline');
      const outPath = ${JSON.stringify(resultsFile)};
      const received = [];
      const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

      rl.on('line', (line) => {
        received.push(JSON.parse(line));
        if (received.length === 4) {
          fs.writeFileSync(outPath, JSON.stringify({ envPipe: process.env.PIPE_NAME, received }), 'utf8');
        }
      });

      // Emit malformed line (must be ignored safely), valid requests, and an unknown command
      process.stdout.write('not-valid-json\\n');
      process.stdout.write(JSON.stringify({ id: '1', command: 'get_status' }) + '\\n');
      process.stdout.write(JSON.stringify({ id: '2', command: 'get_diagnostics_summary' }) + '\\n');
      process.stdout.write(JSON.stringify({ id: '3', command: 'drop_database' }) + '\\n');
      process.stdout.write(JSON.stringify({ id: '4', command: 'get_status' }) + '\\n');
    `, 'utf8');

    let statusCalls = 0;
    const bridge = createPipeBridge({
      pipeName: 'MovieCatalogServicePipe',
      exePath: mockHostScript,
      existsSync: () => true,
      spawn: (exe, _args, opts) => spawn(process.execPath, [exe], opts),
      getStatus: () => {
        statusCalls += 1;
        return { serviceReady: true, port: 3000, moviesCount: 15, call: statusCalls };
      },
      getDiagnostics: () => ({
        logDir: '/tmp/logs',
        lastError: null,
        recentLogLines: ['2026-12-11 INFO ready']
      })
    });

    assert.equal(bridge.start(), true);
    assert.equal(bridge.isRunning(), true);

    const deadline = Date.now() + 5000;
    while (!fs.existsSync(resultsFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(fs.existsSync(resultsFile), true, 'mock pipe host should receive all bridge responses');

    const data = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
    assert.equal(data.envPipe, 'MovieCatalogServicePipe');
    assert.equal(data.received.length, 4);
    assert.deepEqual(data.received[0], { id: '1', ok: true, data: { serviceReady: true, port: 3000, moviesCount: 15, call: 1 } });
    assert.equal(data.received[1].id, '2');
    assert.equal(data.received[1].ok, true);
    assert.deepEqual(data.received[1].data.recentLogLines, ['2026-12-11 INFO ready']);
    assert.equal(data.received[2].id, '3');
    assert.equal(data.received[2].ok, false);
    assert.equal(data.received[2].code, 'UNKNOWN_COMMAND');
    assert.equal(data.received[3].id, '4');
    assert.equal(data.received[3].ok, true);

    await bridge.stop();
    assert.equal(bridge.isRunning(), false);
  });

  it('enforces Phase 3 Named Pipe ACL, narrow SCM SDDL, WinExe Tray build, Session-0 PipeHost stdio, and CI verification contracts', () => {
    const svcXml = fs.readFileSync(path.join(REPO, 'scripts', 'windows', 'MovieCatalogService.xml'), 'utf8');
    assert.ok(svcXml.includes('<env name="PIPE_NAME" value="MovieCatalogServicePipe"/>'));

    const pipeHostProg = fs.readFileSync(path.join(REPO, 'windows', 'src', 'MovieCatalog.PipeHost', 'Program.cs'), 'utf8');
    assert.ok(pipeHostProg.includes('Console.OpenStandardInput()'));
    assert.ok(pipeHostProg.includes('Console.OpenStandardOutput()'));
    assert.equal(/Console\.(InputEncoding|OutputEncoding)\s*=/.test(pipeHostProg), false, 'net48 PipeHost must not assign Console.InputEncoding or Console.OutputEncoding in Session 0');

    const svcCommon = fs.readFileSync(path.join(REPO, 'scripts', 'windows', 'service-common.ps1'), 'utf8');
    assert.ok(svcCommon.includes('(A;;CCLCSWRPWPLOCRRC;;;BU)'), 'service-common.ps1 must grant narrow BU service control ACE');
    assert.equal(/\(A;;[^)]*(DC|WD|WO|SD|GA)[^)]*;;;BU\)/i.test(svcCommon), false, 'must never grant DC/WD/WO/SD/GA to BUILTIN\\Users');

    const installSvc = fs.readFileSync(path.join(REPO, 'scripts', 'windows', 'install-service.ps1'), 'utf8');
    assert.ok(installSvc.includes('Set-MovieCatalogServiceControlPermissions'));
    assert.ok(installSvc.includes('Grant-BuiltinUsersAcl'));
    assert.ok(installSvc.includes('PIPE_NAME'));

    const pipeSecCs = fs.readFileSync(path.join(REPO, 'windows', 'src', 'MovieCatalog.PipeCore', 'NamedPipeSecurity.cs'), 'utf8');
    assert.ok(pipeSecCs.includes('FILE_FLAG_FIRST_PIPE_INSTANCE'));
    assert.ok(pipeSecCs.includes('PIPE_REJECT_REMOTE_CLIENTS'));
    assert.ok(pipeSecCs.includes('AnonymousSid'));
    assert.ok(pipeSecCs.includes('NetworkSid'));
    assert.equal(pipeSecCs.includes('WorldSid'), false, 'Pipe ACL builder must never reference Everyone / WorldSid');

    const trayCsproj = fs.readFileSync(path.join(REPO, 'windows', 'src', 'MovieCatalog.Tray', 'MovieCatalog.Tray.csproj'), 'utf8');
    for (const fragment of [
      '<OutputType>WinExe</OutputType>',
      '<TargetFramework>net8.0-windows</TargetFramework>',
      '<UseWindowsForms>true</UseWindowsForms>',
      '<RuntimeIdentifier>win-x64</RuntimeIdentifier>',
      '<SelfContained>true</SelfContained>',
      '<PublishSingleFile>true</PublishSingleFile>'
    ]) {
      assert.ok(trayCsproj.includes(fragment), `MovieCatalog.Tray.csproj missing ${fragment}`);
    }

    const trayCtx = fs.readFileSync(path.join(REPO, 'windows', 'src', 'MovieCatalog.Tray', 'TrayApplicationContext.cs'), 'utf8');
    for (const label of [
      'Open MovieCatalog',
      'Service status:',
      '"Start"',
      '"Restart"',
      '"Stop"',
      'Open logs',
      'Exit Tray'
    ]) {
      assert.ok(trayCtx.includes(label), `TrayApplicationContext.cs missing required menu item ${label}`);
    }
    assert.ok(trayCtx.includes('RequestTrayExit'), 'Tray exit must route through RequestTrayExit without stopping service');

    const trayCoord = fs.readFileSync(path.join(REPO, 'windows', 'src', 'MovieCatalog.Tray.Core', 'TrayCoordinator.cs'), 'utf8');
    assert.ok(trayCoord.includes('Never hosts or launches node.exe and never stops the service when exiting the Tray'));

    const trayIntegration = fs.readFileSync(path.join(REPO, 'scripts', 'windows', 'test-tray-integration.ps1'), 'utf8');
    assert.ok(trayIntegration.includes('Get-ServiceDiagnosticsTail'));
    assert.ok(trayIntegration.includes('AddSeconds(30)'));
    assert.ok(trayIntegration.includes('unpriv-temp'));
    assert.ok(trayIntegration.includes('dotnet-bundle-extract'));
    assert.ok(trayIntegration.includes("EnvironmentVariables['TEMP']"));
    assert.ok(trayIntegration.includes("EnvironmentVariables['TMP']"));
    assert.ok(trayIntegration.includes("EnvironmentVariables['DOTNET_BUNDLE_EXTRACT_BASE_DIR']"));
    const lastExitInitMatches = trayIntegration.match(/\$global:LASTEXITCODE\s*=\s*0/g) || [];
    assert.ok(lastExitInitMatches.length >= 3, 'test-tray-integration.ps1 must initialize $global:LASTEXITCODE = 0 before .ps1 invocations under Set-StrictMode');

    const workflow = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'windows-package.yml'), 'utf8');
    assert.ok(workflow.includes('actions/setup-dotnet@v4'));
    assert.ok(workflow.includes('dotnet test windows/MovieCatalog.sln -c Release'));
    assert.ok(workflow.includes('test-tray-integration.ps1'));
  });

  it('real server.getServiceRuntimeStatus() and wsServer.getClientCount() return numeric connected client count', async () => {
    const WebSocket = require('ws');
    const { createServer } = require('../../server');
    const WebSocketServer = require('../../server/realtime/ws-server');

    assert.equal(WebSocketServer.prototype.getClientCount.call({}), 0);

    const dir = makeTmpDir('mc-runtime-status-');
    const libraryPath = path.join(dir, 'Library');
    const dataDir = path.join(dir, 'data');
    fs.mkdirSync(libraryPath, { recursive: true });

    const server = createServer({ port: 0, libraryPath, dataDir, quiet: true });
    let ws = null;
    try {
      const { port } = await server.start();

      const before = server.getServiceRuntimeStatus();
      assert.equal(before.serviceReady, true);
      assert.equal(before.port, port);
      assert.equal(typeof before.wsClients, 'number');
      assert.equal(before.wsClients, 0);
      assert.equal(server.wsServer.getClientCount(), 0);

      ws = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });

      const during = server.getServiceRuntimeStatus();
      assert.equal(typeof during.wsClients, 'number');
      assert.equal(during.wsClients, 1);
      assert.equal(server.wsServer.getClientCount(), 1);
    } finally {
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        await new Promise((resolve) => {
          ws.once('close', resolve);
          ws.close();
        });
      }
      await server.stop();
    }
  });
});
