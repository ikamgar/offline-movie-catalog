'use strict';
/**
 * P8c G6 — smoke-test scripts/bench.js on a tiny fixture.
 *
 * Asserts the harness completes end-to-end and emits a BENCH_RESULT line
 * with the expected shape. Deliberately does NOT assert timing values
 * (machine-dependent) — the real 20k numbers live in the phase report.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const BENCH = path.join(REPO, 'scripts', 'bench.js');
const {
  isTransientSocketError,
  httpGetRaw,
  httpGetWithRetry,
  waitFirstAnswer,
  measureLatencies,
  startUserProbe
} = require(BENCH);

/** Helper to reserve an ephemeral port cleanly for delayed-start tests. */
function reservePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Track open TCP sockets on a net/http Server so teardown never hangs. */
function trackServer(server) {
  const sockets = new Set();
  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));
  });
  return async () => {
    for (const sock of sockets) sock.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  };
}

describe('scripts/bench.js smoke (P8c G6)', () => {
  let stdout = '';
  let stderr = '';
  let exitCode = null;

  before(async () => {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        BENCH, '--movies', '8', '--animation', '2', '--iranian', '2',
        '--series', '2', '--games', '2'
      ], { cwd: REPO, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('bench smoke timed out'));
      }, 120000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        exitCode = code;
        resolve();
      });
      child.on('error', reject);
    });
  });

  after(() => { /* temp dirs are cleaned by bench itself */ });

  it('exits 0 and prints one BENCH_RESULT line', () => {
    assert.equal(exitCode, 0, `bench failed:\n${stderr.slice(-1500)}\n${stdout.slice(-1500)}`);
    const lines = stdout.split(/\r?\n/).filter((l) => l.startsWith('BENCH_RESULT '));
    assert.equal(lines.length, 1, 'exactly one BENCH_RESULT line');
  });

  it('BENCH_RESULT carries the expected keys and shapes', () => {
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith('BENCH_RESULT '));
    const result = JSON.parse(line.slice('BENCH_RESULT '.length));

    assert.equal(result.totalFixtures, 16);
    assert.ok(Number.isFinite(result.cacheBytes) && result.cacheBytes > 0, 'cacheBytes');

    for (const run of [result.coldNoCache, result.warmWithCache]) {
      assert.ok(run, 'both runs present');
      assert.ok(Number.isFinite(run.firstAnswerMs), 'firstAnswerMs');
      assert.ok(Number.isFinite(run.reconcileMs), 'reconcileMs');
      // Tiny fixtures can finish the reconcile before the first answer —
      // bench.js reports that variant distinctly; both prove the flag exists.
      assert.ok(
        run.reconcileDetection === 'meta.scanning' ||
        run.reconcileDetection === 'meta.scanning (done at first answer)',
        `P8c flag detected (got ${run.reconcileDetection})`
      );
      assert.ok(Array.isArray(run.latencies.cond304.statuses), '304 statuses reported');
      assert.ok(run.latencies.cond304.statuses.includes(304), 'If-None-Match produces 304');
      assert.ok(run.rawBytes > 0 && run.gzipBytes > 0, 'payload bytes');
      assert.ok(run.gzipSupported, 'gzip supported on this HEAD');
      assert.ok(typeof run.etag === 'string' && run.etag.startsWith('"'), 'quoted ETag');
      assert.ok(Number.isFinite(run.latencies.plain.p50Ms), 'plain p50');
    }

    // Warm start must beat the cold start on first answer (cache is the point)
    assert.ok(result.warmWithCache.firstAnswerMs <= result.coldNoCache.firstAnswerMs + 1000,
      'warm first answer not worse than cold');
  });
});

describe('scripts/bench.js HTTP probe resilience', () => {
  it('classifies transient socket errors vs timeouts and HTTP failures', () => {
    assert.equal(isTransientSocketError({ code: 'ECONNRESET', message: 'read ECONNRESET' }), true);
    assert.equal(isTransientSocketError({ code: 'EPIPE', message: 'write EPIPE' }), true);
    assert.equal(isTransientSocketError({ code: 'ECONNABORTED', message: 'aborted' }), true);
    assert.equal(isTransientSocketError({ message: 'socket hang up' }), true);
    assert.equal(isTransientSocketError({ code: 'ETIMEDOUT', message: 'request timeout' }), false);
    assert.equal(isTransientSocketError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }), false);
    assert.equal(isTransientSocketError(new Error('boom')), false);
  });

  it('probes a server that becomes ready after an initialization delay', async () => {
    const port = await reservePort();
    let phase = 0;
    const server = http.createServer((req, res) => {
      phase += 1;
      if (phase === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ scanning: true }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ meta: { scanning: false }, movies: [] }));
    });
    const closeServer = trackServer(server);
    const listenTimer = setTimeout(() => {
      server.listen(port, '127.0.0.1');
    }, 80);

    try {
      const startedAt = Number(process.hrtime.bigint() / 1000n) / 1000;
      const { firstAnswerMs, res } = await waitFirstAnswer(port, startedAt, {
        timeoutMs: 3000,
        pollIntervalMs: 20
      });
      assert.equal(res.status, 200);
      assert.ok(firstAnswerMs >= 50, `expected measurable readiness delay, got ${firstAnswerMs}ms`);
      assert.ok(phase >= 2, 'expected initial 503 before 200');
    } finally {
      clearTimeout(listenTimer);
      await closeServer();
    }
  });

  it('recovers from transient ECONNRESET on reused keep-alive sockets within bounded retries', async () => {
    let requestCount = 0;
    const srv = net.createServer((sock) => {
      sock.on('data', () => {
        requestCount += 1;
        if (requestCount === 2) {
          // Simulate server closing/resetting a pooled keep-alive socket mid-reuse
          if (typeof sock.resetAndDestroy === 'function') sock.resetAndDestroy();
          else sock.destroy();
          return;
        }
        const body = JSON.stringify({ ok: true, requestCount });
        sock.write(
          'HTTP/1.1 200 OK\r\n' +
          'Content-Type: application/json\r\n' +
          `Content-Length: ${Buffer.byteLength(body)}\r\n` +
          'Connection: keep-alive\r\n\r\n' +
          body
        );
      });
    });
    const closeServer = trackServer(srv);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    try {
      const first = await httpGetWithRetry(port, {}, '/api/movies', { agent, maxRetries: 2, retryDelayMs: 5 });
      assert.equal(first.status, 200);

      // Second call reuses the pooled socket, hits read ECONNRESET / hang up, and recovers on retry #1
      const second = await httpGetWithRetry(port, {}, '/api/movies', { agent, maxRetries: 2, retryDelayMs: 5 });
      assert.equal(second.status, 200);
      assert.equal(JSON.parse(second.body.toString('utf8')).requestCount, 3);
    } finally {
      agent.destroy();
      await closeServer();
      await new Promise((r) => setTimeout(r, 20));
      const totalSockets = Object.values(agent.sockets).reduce((n, list) => n + list.length, 0);
      const totalFree = Object.values(agent.freeSockets).reduce((n, list) => n + list.length, 0);
      assert.equal(totalSockets, 0);
      assert.equal(totalFree, 0);
    }
  });

  it('recovers from transient ECONNRESET during measureLatencies and cleans up sockets', async () => {
    let requests = 0;
    const srv = net.createServer((sock) => {
      sock.on('data', (chunk) => {
        requests += 1;
        // Inject one mid-series keep-alive reset on request #3
        if (requests === 3) {
          if (typeof sock.resetAndDestroy === 'function') sock.resetAndDestroy();
          else sock.destroy();
          return;
        }
        const text = chunk.toString('utf8');
        const hasGzip = /accept-encoding:\s*gzip/i.test(text);
        const body = JSON.stringify({ meta: { scanning: false }, movies: [] });
        const headers = [
          'HTTP/1.1 200 OK',
          'Content-Type: application/json',
          ...(hasGzip ? ['X-Gzip-Checked: 1'] : []),
          `Content-Length: ${Buffer.byteLength(body)}`,
          'Connection: keep-alive',
          '',
          ''
        ].join('\r\n');
        sock.write(headers + body);
      });
    });
    const closeServer = trackServer(srv);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;

    try {
      const lat = await measureLatencies(port, null, {
        samples: 4,
        maxRetries: 2,
        retryDelayMs: 5
      });
      assert.ok(Number.isFinite(lat.plain.p50Ms) && lat.plain.p50Ms >= 0);
      assert.ok(Number.isFinite(lat.gzip.p50Ms) && lat.gzip.p50Ms >= 0);
      // 4 plain + 4 gzip + 1 transient reset retry = 9 requests
      assert.equal(requests, 9);
    } finally {
      await closeServer();
    }
  });

  it('fails cleanly on persistent ECONNRESET instead of hanging or falsely passing', async () => {
    let attemptsSeen = 0;
    const srv = net.createServer((sock) => {
      sock.on('data', () => {
        attemptsSeen += 1;
        if (typeof sock.resetAndDestroy === 'function') sock.resetAndDestroy();
        else sock.destroy();
      });
    });
    const closeServer = trackServer(srv);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });

    try {
      await assert.rejects(
        () => httpGetWithRetry(port, {}, '/api/movies', {
          agent,
          maxRetries: 2,
          retryDelayMs: 5
        }),
        (err) => {
          assert.equal(err.code, 'ECONNRESET');
          assert.equal(err.attempts, 3);
          assert.match(err.message, /3 attempts on GET \/api\/movies/);
          return true;
        }
      );
      assert.equal(attemptsSeen, 3);

      await assert.rejects(
        () => measureLatencies(port, null, { samples: 2, maxRetries: 1, retryDelayMs: 5 }),
        (err) => err.code === 'ECONNRESET'
      );
    } finally {
      agent.destroy();
      await closeServer();
      await new Promise((r) => setTimeout(r, 20));
      const totalSockets = Object.values(agent.sockets).reduce((n, list) => n + list.length, 0);
      const totalFree = Object.values(agent.freeSockets).reduce((n, list) => n + list.length, 0);
      assert.equal(totalSockets, 0);
      assert.equal(totalFree, 0);
    }
  });

  it('fails within bounded timeout with a clear diagnostic when server never becomes ready or exits early', async () => {
    const unusedPort = await reservePort();
    const startedAt = Number(process.hrtime.bigint() / 1000n) / 1000;

    await assert.rejects(
      () => waitFirstAnswer(unusedPort, startedAt, { timeoutMs: 120, pollIntervalMs: 20 }),
      (err) => {
        assert.match(err.message, /no \/api\/movies 200 within 120 ms/);
        assert.match(err.message, /last:/);
        return true;
      }
    );

    await assert.rejects(
      () => waitFirstAnswer(unusedPort, startedAt, {
        timeoutMs: 5000,
        pollIntervalMs: 20,
        checkAlive: () => { throw new Error('server exited unexpectedly (code=1, signal=null)'); }
      }),
      /server exited unexpectedly/
    );
  });

  it('does not mask genuine HTTP 500 or malformed JSON responses as transient success', async () => {
    let calls = 0;
    const server = http.createServer((req, res) => {
      calls += 1;
      if (req.url === '/bad-json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{not valid json');
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal failure' }));
    });
    const closeServer = trackServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const raw500 = await httpGetWithRetry(port, {}, '/api/movies', { maxRetries: 3, retryDelayMs: 5 });
      assert.equal(raw500.status, 500);
      assert.equal(calls, 1, 'HTTP 500 must not be retried as a transient socket reset');

      await assert.rejects(
        () => measureLatencies(port, null, { samples: 2, maxRetries: 3, retryDelayMs: 5 }),
        (err) => {
          assert.equal(err.status, 500);
          assert.equal(err.attempts, 1);
          assert.match(err.message, /unexpected HTTP 500/);
          return true;
        }
      );

      const startedAt = Number(process.hrtime.bigint() / 1000n) / 1000;
      await assert.rejects(
        () => waitFirstAnswer(port, startedAt, { pathname: '/bad-json', timeoutMs: 100, pollIntervalMs: 20 }),
        /invalid JSON on HTTP 200/
      );
    } finally {
      await closeServer();
    }
  });

  it('handles premature response close cleanly in httpGetRaw and startUserProbe', async () => {
    const srv = net.createServer((sock) => {
      sock.once('data', () => {
        // Send headers declaring 100 bytes, send 5 bytes, then close abruptly
        sock.write('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhello');
        setTimeout(() => sock.end(), 10);
      });
    });
    const closeServer = trackServer(srv);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;

    try {
      await assert.rejects(
        () => httpGetRaw(port, {}, '/api/movies'),
        (err) => err.code === 'ECONNRESET'
      );

      const stopProbe = startUserProbe(port, { intervalMs: 20 });
      await new Promise((r) => setTimeout(r, 60));
      const probeStats = await stopProbe();
      assert.ok(probeStats.errors >= 1);
      assert.ok(probeStats.statuses.includes('error'));
    } finally {
      await closeServer();
    }
  });
});
