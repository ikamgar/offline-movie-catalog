'use strict';
/**
 * Phase 2 — WinSW graceful stop helper.
 *
 * Invoked by WinSW via <stopexecutable>/<stoparguments> when Windows SCM
 * requests service stop. Writes the resolved STOP_FILE atomically so the
 * running server.js process flushes stores, closes WebSocket/HTTP servers,
 * and exits cleanly with status 0 before WinSW's stoptimeout expires.
 */

const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('../server/config');

function requestServiceStop(options) {
  const opts = options || {};
  const cfg = resolveConfig(opts);
  const stopFile = cfg.stopFile;
  const dir = path.dirname(stopFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${stopFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, `stop ${new Date().toISOString()}\n`, 'utf8');
  fs.renameSync(tmpFile, stopFile);
  return stopFile;
}

if (require.main === module) {
  try {
    const written = requestServiceStop();
    console.log(`  [SERVICE-STOP] Stop signal written: ${written}`);
    process.exit(0);
  } catch (err) {
    console.error(`  [SERVICE-STOP] Failed to write stop signal: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { requestServiceStop };
