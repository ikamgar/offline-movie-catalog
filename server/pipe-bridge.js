'use strict';
/**
 * Phase 3 — Service-side bridge between server.js and MovieCatalog.PipeHost.exe.
 *
 * When MovieCatalogService runs on Windows (PIPE_NAME set in XML and
 * MovieCatalog.PipeHost.exe present), server.js spawns the tiny native PipeHost
 * helper under the same LocalService token. PipeHost owns the Windows Named Pipe
 * (PipeSecurity ACL, PIPE_REJECT_REMOTE_CLIENTS, FILE_FLAG_FIRST_PIPE_INSTANCE,
 * WindowsIdentity verification, framing, size limits) and forwards only
 * allow-listed read-only telemetry queries to this bridge over private stdio.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const readline = require('readline');

function createPipeBridge(options) {
  const opts = options || {};
  const pipeName = opts.pipeName || '';
  const exePath = opts.exePath || '';
  const getStatus = typeof opts.getStatus === 'function' ? opts.getStatus : () => ({});
  const getDiagnostics = typeof opts.getDiagnostics === 'function' ? opts.getDiagnostics : () => ({});
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const warn = typeof opts.warn === 'function' ? opts.warn : () => {};
  const spawnFn = opts.spawn || spawn;
  const existsSync = opts.existsSync || fs.existsSync;

  let child = null;
  let rl = null;
  let stopped = false;

  function sendLine(obj) {
    if (!child || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return;
    try {
      child.stdin.write(JSON.stringify(obj) + '\n');
    } catch { /* ignore broken pipe on shutdown */ }
  }

  function handleMessage(line) {
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      return;
    }
    if (!req || typeof req !== 'object' || typeof req.id !== 'string' || req.id.length > 64) {
      return;
    }

    let payload;
    try {
      if (req.command === 'get_status') {
        payload = { id: req.id, ok: true, data: getStatus() };
      } else if (req.command === 'get_diagnostics_summary') {
        payload = { id: req.id, ok: true, data: getDiagnostics() };
      } else {
        payload = { id: req.id, ok: false, code: 'UNKNOWN_COMMAND', error: 'Unknown bridge command' };
      }
    } catch (err) {
      payload = { id: req.id, ok: false, code: 'INTERNAL_ERROR', error: err && err.message ? err.message : 'Status unavailable' };
    }
    sendLine(payload);
  }

  function start() {
    if (stopped || child) return false;
    if (!pipeName) {
      return false;
    }
    if (!exePath || !existsSync(exePath)) {
      warn(`pipe-bridge skipped: PipeHost binary not found (${exePath || '<empty>'})`);
      return false;
    }

    child = spawnFn(exePath, [], {
      env: { ...process.env, PIPE_NAME: pipeName },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    child.on('error', (err) => {
      warn(`pipe-bridge failed to start (${err.message})`);
      child = null;
    });

    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        const lines = String(chunk).split(/\r?\n/);
        for (const rawLine of lines) {
          const text = rawLine.trim();
          if (text) warn(`pipe-host: ${text.slice(0, 240)}`);
        }
      });
    }

    if (child.stdout) {
      rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on('line', handleMessage);
    }

    child.on('exit', (code, signal) => {
      if (!stopped) {
        warn(`pipe-host exited unexpectedly (code ${code}, signal ${signal || 'none'})`);
      }
      if (rl) {
        try { rl.close(); } catch {}
        rl = null;
      }
      child = null;
    });

    log(`pipe-bridge started (${pipeName})`);
    return true;
  }

  function stop() {
    stopped = true;
    if (rl) {
      try { rl.close(); } catch {}
      rl = null;
    }
    const c = child;
    child = null;
    if (!c) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      c.once('exit', done);
      try {
        if (c.stdin && !c.stdin.destroyed) c.stdin.end();
      } catch {}
      setTimeout(() => {
        try { c.kill(); } catch {}
        done();
      }, 1000).unref();
    });
  }

  return {
    start,
    stop,
    isRunning: () => !!child
  };
}

module.exports = { createPipeBridge };
