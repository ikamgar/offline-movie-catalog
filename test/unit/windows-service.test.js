'use strict';
/**
 * Phase 2 — Windows Service (WinSW) integration & contract unit tests.
 * Verifies:
 *  - CONFIG_PATH / LOG_DIR / STOP_FILE overrides in server/config.js (and defaults)
 *  - scripts/stop-service.js atomic stop-file creation
 *  - Real server.js child process logging to LOG_DIR and graceful exit via stop-service.js
 *  - MovieCatalogService.xml, WinSW-LICENSE.txt, PowerShell scripts, Start.bat / Stop.bat,
 *    and CI workflow pinning invariants (SHA-256 consistency, no blanket node.exe kills)
 */
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const { resolveConfig } = require('../../server/config');
const { requestServiceStop } = require('../../scripts/stop-service');

const REPO = path.join(__dirname, '..', '..');
const PINNED_WINSW_VERSION = '2.14.2';
const PINNED_WINSW_SHA256 = '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448';

const tmpDirs = [];
function makeTmpDir(prefix = 'mc-win-svc-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tmpDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHttp200(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return res;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for 200 OK at ${url}`);
}

describe('Phase 2 - Windows Service config, graceful stop, and packaging contracts', () => {
  it('resolveConfig preserves defaults and supports CONFIG_PATH, LOG_DIR, STOP_FILE overrides', () => {
    const rootDir = makeTmpDir('mc-cfg-');

    const defaults = resolveConfig({ env: {}, rootDir, existsSync: () => false });
    assert.equal(defaults.configPath, path.join(rootDir, 'config.json'));
    assert.equal(defaults.logDir, path.join(rootDir, 'logs'));
    assert.equal(defaults.stopFile, path.join(rootDir, 'logs', 'stop.request'));
    assert.equal(defaults.sources.logDir, 'default');
    assert.equal(defaults.sources.stopFile, 'default');

    const logOnly = resolveConfig({
      env: { LOG_DIR: path.join(rootDir, 'svc-logs') },
      rootDir,
      existsSync: () => false
    });
    assert.equal(logOnly.logDir, path.join(rootDir, 'svc-logs'));
    assert.equal(logOnly.stopFile, path.join(rootDir, 'svc-logs', 'stop.request'));
    assert.equal(logOnly.sources.logDir, 'env');
    assert.equal(logOnly.sources.stopFile, 'default');

    const customCfgPath = path.join(rootDir, 'programdata', 'config.json');
    fs.mkdirSync(path.dirname(customCfgPath), { recursive: true });
    fs.writeFileSync(customCfgPath, JSON.stringify({ port: 4123 }), 'utf8');

    const overridden = resolveConfig({
      env: {
        CONFIG_PATH: customCfgPath,
        LOG_DIR: 'relative-logs',
        STOP_FILE: path.join(rootDir, 'run', 'stop.request')
      },
      rootDir
    });
    assert.equal(overridden.usedConfigFile, true);
    assert.equal(overridden.configPath, customCfgPath);
    assert.equal(overridden.port, 4123);
    assert.equal(overridden.logDir, path.join(rootDir, 'relative-logs'));
    assert.equal(overridden.stopFile, path.join(rootDir, 'run', 'stop.request'));
    assert.equal(overridden.sources.logDir, 'env');
    assert.equal(overridden.sources.stopFile, 'env');
  });

  it('requestServiceStop creates parent dir and atomically writes STOP_FILE', () => {
    const dir = makeTmpDir('mc-stop-helper-');
    const stopFile = path.join(dir, 'nested', 'run', 'stop.request');
    const written = requestServiceStop({ env: { STOP_FILE: stopFile }, rootDir: dir });

    assert.equal(written, stopFile);
    assert.equal(fs.existsSync(stopFile), true);
    const content = fs.readFileSync(stopFile, 'utf8');
    assert.ok(content.startsWith('stop '), `unexpected stop content: ${content}`);
    const entries = fs.readdirSync(path.dirname(stopFile));
    assert.deepEqual(entries, ['stop.request']);
  });

  it('real server.js child writes logs strictly to LOG_DIR and exits 0 via scripts/stop-service.js', async () => {
    const svcRoot = makeTmpDir('mc-svc-run-');
    const libraryDir = path.join(svcRoot, 'Library');
    const dataDir = path.join(svcRoot, 'data');
    const logDir = path.join(svcRoot, 'logs');
    const runDir = path.join(svcRoot, 'run');
    const stopFile = path.join(runDir, 'stop.request');
    const configPath = path.join(svcRoot, 'config.json');
    fs.mkdirSync(path.join(libraryDir, 'Movies', 'Action'), { recursive: true });

    const port = await getFreePort();
    fs.writeFileSync(configPath, JSON.stringify({ port }), 'utf8');

    const env = {
      ...process.env,
      CONFIG_PATH: configPath,
      LIBRARY_PATH: libraryDir,
      DATA_DIR: dataDir,
      LOG_DIR: logDir,
      STOP_FILE: stopFile
    };
    delete env.PORT;

    const child = spawn(process.execPath, [path.join(REPO, 'server.js')], {
      cwd: REPO,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });

    const exitPromise = new Promise((resolve) => {
      child.on('exit', (code, signal) => resolve({ code, signal }));
    });

    try {
      const cfgRes = await waitForHttp200(`http://127.0.0.1:${port}/api/config`);
      const cfgBody = await cfgRes.json();
      assert.ok(cfgBody && typeof cfgBody.version === 'string');

      const stopRes = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'stop-service.js')], {
        cwd: REPO,
        env,
        encoding: 'utf8',
        timeout: 5000
      });
      assert.equal(stopRes.status, 0, `stop-service.js failed: ${stopRes.stdout}\n${stopRes.stderr}`);

      const { code, signal } = await Promise.race([
        exitPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('server.js stop timeout')), 10000))
      ]);
      assert.equal(signal, null);
      assert.equal(code, 0, `server.js expected clean exit 0, got ${code}\nOUT:\n${stdout}\nERR:\n${stderr}`);

      assert.equal(fs.existsSync(stopFile), false, 'stop.request consumed by server');
      assert.equal(fs.existsSync(path.join(dataDir, 'catalog.json')), true, 'catalog saved into DATA_DIR');

      const logFiles = fs.readdirSync(logDir).filter((n) => n.startsWith('app-') && n.endsWith('.log'));
      assert.equal(logFiles.length, 1, 'app log written inside LOG_DIR');
      const logContent = fs.readFileSync(path.join(logDir, logFiles[0]), 'utf8');
      assert.ok(logContent.includes(`port=${port}`), 'startup port logged');
      assert.ok(logContent.includes('stop request received'), 'stop request logged');
      assert.ok(logContent.includes('shutdown complete'), 'clean shutdown completion logged');
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
  });

  it('MovieCatalogService.xml, WinSW license, and pinned SHA-256 contracts match across all packaging/service files', () => {
    const xmlPath = path.join(REPO, 'scripts', 'windows', 'MovieCatalogService.xml');
    const xml = fs.readFileSync(xmlPath, 'utf8');

    for (const requiredFragment of [
      '<id>MovieCatalogService</id>',
      '<executable>%BASE%\\..\\runtime\\node.exe</executable>',
      '<startarguments>"%BASE%\\..\\app\\server.js"</startarguments>',
      '<workingdirectory>%BASE%\\..\\app</workingdirectory>',
      '<domain>NT AUTHORITY</domain>',
      '<user>LocalService</user>',
      '<startmode>Automatic</startmode>',
      '<onfailure action="restart" delay="5 sec"/>',
      '<onfailure action="none"/>',
      '<resetfailure>1 hour</resetfailure>',
      '<stopexecutable>%BASE%\\..\\runtime\\node.exe</stopexecutable>',
      '<stoparguments>"%BASE%\\..\\app\\scripts\\stop-service.js"</stoparguments>',
      '<stoptimeout>15 sec</stoptimeout>',
      '<stopparentprocessfirst>true</stopparentprocessfirst>',
      '<logpath>%ProgramData%\\MovieCatalog\\logs</logpath>',
      'roll-by-size',
      'name="LIBRARY_PATH"',
      'name="DATA_DIR"',
      'name="LOG_DIR"',
      'name="STOP_FILE"',
      'name="CONFIG_PATH"'
    ]) {
      assert.ok(xml.includes(requiredFragment), `MovieCatalogService.xml missing: ${requiredFragment}`);
    }
    assert.equal(/<delayedAutoStart\b/i.test(xml), false, 'MovieCatalogService.xml must NOT contain <delayedAutoStart> (WinSW v2 treats its presence as enabling delayed auto-start)');

    const installSvcScript = fs.readFileSync(path.join(REPO, 'scripts', 'windows', 'install-service.ps1'), 'utf8');
    assert.ok(installSvcScript.includes('<startmode>Automatic</startmode>'), 'install-service.ps1 generated XML must keep <startmode>Automatic</startmode>');
    assert.equal(/<delayedAutoStart\b/i.test(installSvcScript), false, 'install-service.ps1 generated XML must NOT contain <delayedAutoStart>');

    const license = fs.readFileSync(path.join(REPO, 'scripts', 'windows', 'WinSW-LICENSE.txt'), 'utf8');
    assert.ok(license.includes('MIT License'), 'WinSW-LICENSE.txt must retain MIT License header');

    const filesWithPinnedVersion = [
      path.join(REPO, 'scripts', 'windows', 'prepare-package.ps1'),
      path.join(REPO, 'scripts', 'windows', 'verify-package.ps1'),
      path.join(REPO, 'scripts', 'windows', 'service-common.ps1'),
      path.join(REPO, '.github', 'workflows', 'windows-package.yml')
    ];
    for (const filePath of filesWithPinnedVersion) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(content.includes(PINNED_WINSW_VERSION), `${path.basename(filePath)} must reference WinSW ${PINNED_WINSW_VERSION}`);
    }

    const filesWithPinnedSha = [
      ...filesWithPinnedVersion,
      path.join(REPO, 'scripts', 'windows', 'install-service.ps1'),
      path.join(REPO, 'scripts', 'windows', 'start-service.ps1'),
      path.join(REPO, 'scripts', 'windows', 'test-service-lifecycle.ps1')
    ];
    for (const filePath of filesWithPinnedSha) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(content.includes(PINNED_WINSW_SHA256), `${path.basename(filePath)} must pin WinSW SHA-256 ${PINNED_WINSW_SHA256}`);
    }
  });

  it('Start.bat, Stop.bat, and PowerShell scripts enforce duplicate-service safety and avoid blanket node.exe kills', () => {
    const startBat = fs.readFileSync(path.join(REPO, 'Start.bat'), 'utf8');
    const stopBat = fs.readFileSync(path.join(REPO, 'Stop.bat'), 'utf8');

    assert.ok(startBat.includes('..\\runtime\\node.exe'), 'Start.bat prefers bundled runtime\\node.exe');
    assert.ok(startBat.includes('sc query MovieCatalogService'), 'Start.bat checks MovieCatalogService state');
    assert.ok(startBat.includes('net.createConnection'), 'Start.bat checks bound TCP port before launching');
    assert.ok(stopBat.includes('sc query MovieCatalogService'), 'Stop.bat checks MovieCatalogService state before writing stop.request');

    const winFiles = fs.readdirSync(path.join(REPO, 'scripts', 'windows'))
      .map((f) => path.join(REPO, 'scripts', 'windows', f));
    for (const f of [...winFiles, path.join(REPO, 'Start.bat'), path.join(REPO, 'Stop.bat')]) {
      const text = fs.readFileSync(f, 'utf8');
      assert.equal(/taskkill\s+\/IM\s+node\.exe/i.test(text), false, `${path.basename(f)} must never blanket-kill node.exe`);
    }
  });
});
