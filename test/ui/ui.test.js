'use strict';
/**
 * UI defect tests — run against the REAL app served by a stub API + WS server.
 * Each test is { todo: '<ID>' } and must fail with MEASURED values in the failure message.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let chromium;
try { chromium = require('playwright').chromium; } catch {}
const { startUIStub } = require('../helpers/ui-stub');

// Screenshots go to a temp dir by default so a full run leaves `git status`
// clean; set KEEP_SHOTS=1 to write them into test-results/shots/ for review.
const SHOTS_DIR = process.env.KEEP_SHOTS
  ? path.join(__dirname, '..', '..', 'test-results', 'shots', 'p3g')
  : fs.mkdtempSync(path.join(os.tmpdir(), 'ui-test-shots-p3g-'));

const many = Array.from({ length: 400 }, (_, i) => {
  const id = String(i + 1).padStart(4, '0');
  return { uid: id, id, title: 'Movie ' + (i + 1), year: 2000 + (i % 25), genres: ['Action'], type: 'Movie', poster: '/api/poster/' + id, imdbRating: null, plotSummary: null };
});

const evil = [
  { uid: '0001', id: '0001', title: '<img src=x onerror="window.__xss=1">Evil', year: 2020, genres: ['Action'], type: 'Movie', poster: '/api/poster/0001' },
  { uid: 'series:greys', id: null, title: "Grey's Anatomy", year: null, genres: [], type: 'Series', poster: '/api/poster/missing', plotSummary: '<img src=x onerror="window.__xss2=1">' }
];

// ─── FE-01 + FE-02 ──────────────────────────────────────────────────────────

describe('FE-01 + FE-02 — grid rebuild + socket/worker leak', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many);
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.addInitScript(() => {
      window.__workers = 0;
      const W = window.Worker;
      window.Worker = function (...a) { window.__workers++; return new W(...a); };
    });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 40);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('FE-01: selecting one card must not rebuild the grid or lose scroll position', async () => {
    for (let i = 0; i < 15; i++) {
      await page.evaluate(() => (document.querySelector('#scrollSentinel') || document.body).scrollIntoView());
      await page.waitForTimeout(200);
    }
    const info = () => page.evaluate(() => {
      let el = document.querySelector('#scrollSentinel'), sc = null;
      while (el && el !== document.documentElement) {
        const cs = getComputedStyle(el);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 5) { sc = el; break; }
        el = el.parentElement;
      }
      sc = sc || document.scrollingElement;
      return { cards: document.querySelectorAll('movie-card').length, scrollTop: Math.round(sc.scrollTop) };
    });
    const before = await info();
    await page.evaluate(() => {
      window.__renders = 0;
      const p = customElements.get('movie-card').prototype, o = p.render;
      p.render = function () { window.__renders++; return o.apply(this, arguments); };
    });
    await page.evaluate((n) => document.querySelectorAll('movie-card')[n - 5].querySelector('[data-action="select"]').click(), before.cards);
    await page.waitForTimeout(500);
    const after = await info();
    const renders = await page.evaluate(() => window.__renders);
    assert.ok(after.cards === before.cards && Math.abs(after.scrollTop - before.scrollTop) < 2 && renders <= 2,
      `cards ${before.cards} -> ${after.cards}, scrollTop ${before.scrollTop} -> ${after.scrollTop}, MovieCard.render() calls: ${renders}`);
  });

  it('FE-02: rescan x3 must keep exactly one WebSocket and not spawn extra Workers', async () => {
    const wkBefore = await page.evaluate(() => window.__workers);
    await page.evaluate(async () => { const { store } = await import('/js/store.js'); for (let i = 0; i < 3; i++) await store.rescan(); });
    await page.waitForTimeout(800);
    const wkAfter = await page.evaluate(() => window.__workers);
    assert.ok(stub.openWs.size <= 1 && wkAfter <= Math.max(wkBefore, 1),
      `open WebSockets: ${stub.openWs.size}, Workers: ${wkBefore} -> ${wkAfter}`);
  });
});

// ─── SEC-04 + FE-04 ─────────────────────────────────────────────────────────

describe('SEC-04 + FE-04 — XSS + onerror placeholder', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(evil);
    page = await browser.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    page.__errors = errors;
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 2);
    await page.waitForTimeout(400);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('SEC-04: markup in title / plotSummary must be rendered as text, never executed', async () => {
    const gridXss = await page.evaluate(() => !!window.__xss);
    await page.evaluate(() => document.querySelectorAll('movie-card')[1].click());
    await page.waitForTimeout(700);
    const detailXss = await page.evaluate(() => !!window.__xss2);
    assert.ok(!gridXss && !detailXss, `grid executed: ${gridXss}, detail executed: ${detailXss}`);
  });

  it('FE-04: a Series with apostrophe in title must get the placeholder when poster 404s', async () => {
    const detailImg = await page.evaluate(() => {
      const detail = document.querySelector('movie-detail');
      if (!detail) return { src: '', shadow: false };
      const img = detail.shadowRoot
        ? detail.shadowRoot.querySelector('img')
        : detail.querySelector('img');
      return { src: img ? img.src : '', shadow: !!detail.shadowRoot };
    });
    const hasScriptErr = page.__errors.some((e) => /Unexpected|Invalid|Syntax/i.test(e));
    assert.ok(detailImg.src.startsWith('data:image/svg+xml'),
      `(a) movie-detail img src after 404: ${detailImg.src.slice(0, 80)} (shadow=${detailImg.shadow})`);
    assert.ok(!hasScriptErr,
      `(b) no script error from onerror handler: ${page.__errors.filter((e) => /Unexpected|Invalid|Syntax/i.test(e)).join(';') || 'none'}`);
  });
});

// ─── SEC-04b — double-escaping (special chars in title) ─────────────────────

const specialTitle = ` Ocean's "Eleven" & Twelve <Remastered> `;
const specialMovie = [
  { uid: '0999', id: '0999', title: specialTitle, year: 2023, genres: ['Action'], type: 'Movie', poster: '/api/poster/0999' },
];

describe('SEC-04b — double-escaping: special chars rendered as text, not HTML entities', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(specialMovie);
    page = await browser.newPage();
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 1);
    await page.waitForTimeout(300);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('SEC-04b: title with quotes, ampersand, angle brackets must display as literal text', async () => {
    const cardText = await page.evaluate(() => {
      const card = document.querySelector('movie-card');
      return card ? card.textContent : '';
    });
    assert.ok(cardText.includes(specialTitle.trim()),
      `card textContent must include the exact title. Got: "${cardText.slice(0, 120)}"`);

    await page.evaluate(() => document.querySelector('movie-card').click());
    await page.waitForTimeout(700);
    const detailText = await page.evaluate(() => {
      const detail = document.querySelector('movie-detail');
      return detail ? detail.textContent : '';
    });
    assert.ok(detailText.includes(specialTitle.trim()),
      `detail textContent must include the exact title. Got: "${detailText.slice(0, 120)}"`);
  });
});

// ─── P3F-ESC — double-escaped nested html`` fragments ───────────────────────
// Owner reports: (1) diagnostics "تداخل اطلاعات" shows literal <div style=…>
// and &amp;quot;; (2) movie-card ID badge shows literal
// <div class="movie-card-id-large">#7669</div>. Owner says Series + Iranian
// look fine, Movie + Animation broken — confirm empirically per type.

const escapeCatalog = [
  { uid: '0001', id: '0001', title: 'Tom & Jerry\'s "Greatest"', year: 2001, genres: ['دوبله فارسی'], type: 'Movie', poster: '/api/poster/0001' },
  { uid: '00002', id: '00002', title: 'Toy <Story> & "More"', year: 1995, genres: ['Animation'], type: 'Animation', poster: '/api/poster/00002' },
  { uid: '0003', id: '0003', title: 'ایرانی & Test "Quote"', year: 2020, genres: ['عاشقانه'], type: 'Iranian', poster: '/api/poster/0003' },
  { uid: 'series:test', id: null, title: 'Series "Test" & <Tag>', year: null, genres: [], type: 'Series', poster: '/api/poster/series' }
];

const escapeDiagnostics = {
  timestamp: new Date().toISOString(),
  summary: {
    totalMovies: escapeCatalog.length,
    totalFiles: escapeCatalog.length,
    totalGenres: 3,
    typeCounts: { Movie: 1, Animation: 1, Iranian: 1, Series: 1 },
    yearRange: { min: 1995, max: 2020 },
    totalIssues: 5
  },
  issues: {
    duplicateIds: [{ id: '0001', count: 2, paths: ['Movies/Action/0001-a.jpg', 'Movies/Drama/0001-b.jpg'] }],
    duplicateSeriesTitles: [{ title: 'Grey\'s "Anatomy" & Co', count: 2 }],
    missingPosters: [{ id: '0004', title: 'Missing "Poster" & <Film>' }],
    invalidFilenames: [{ file: 'bad file <name> & "quote".jpg', reason: 'Invalid format' }],
    missingYears: [],
    unknownTypes: [{ id: '0005', title: 'Unknown "Type" & <Thing>' }],
    brokenLinks: [],
    emptyGenres: [],
    orphanMetadata: [{ key: 'orphan:999 "meta" & <tag>' }],
    conflictingMetadata: [
      {
        key: 'Movie:1596',
        type: 'Movie',
        entries: [
          { title: 'Tom & Jerry\'s "Greatest"', year: 2001, path: 'Movies/Action/0001-t.jpg' },
          { title: 'Tom & Jerry\'s "Best"', year: 2002, path: 'Movies/Comedy/0001-t.jpg' }
        ]
      }
    ]
  },
  storage: {
    warnings: [
      { kind: 'corrupt-quarantined', file: 'file & "name" <bad>.jpg', detail: 'checksum mismatch' }
    ]
  },
  stats: { genreDistribution: {}, yearDistribution: {}, topDecades: {} }
};

describe('P3F-ESC — no literal tags / double-escaped entities in rendered UI', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(escapeCatalog, { diagnostics: escapeDiagnostics });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 4);
    await page.waitForTimeout(400);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P3F-ESC-1: grid cards show no literal <div>/<span> badge markup (report per type)', async () => {
    const results = await page.evaluate(() => {
      const out = {};
      for (const t of ['Movie', 'Animation', 'Iranian', 'Series']) {
        const card = Array.from(document.querySelectorAll('movie-card'))
          .find(c => c.movie && c.movie.type === t);
        if (!card) { out[t] = { found: false }; continue; }
        const text = card.textContent || '';
        out[t] = {
          found: true,
          text: text.slice(0, 300),
          literalIdBadge: text.includes('<div class="movie-card-id-large">'),
          literalDiv: /<div[\s>]/.test(text),
          doubleEscQuote: text.includes('&amp;quot;'),
          doubleEscLt: text.includes('&lt;')
        };
      }
      return out;
    });
    console.log('P3F typeReport:', JSON.stringify(results, null, 2));
    const failures = [];
    for (const [type, report] of Object.entries(results)) {
      if (!report.found) { failures.push(`[${type}] not found`); continue; }
      if (report.literalIdBadge || report.literalDiv || report.doubleEscQuote || report.doubleEscLt) {
        failures.push(`[${type}] literalIdBadge=${report.literalIdBadge}, literalDiv=${report.literalDiv}, ` +
          `doubleEscQuote=${report.doubleEscQuote}, doubleEscLt=${report.doubleEscLt}, text="${report.text}"`);
      }
    }
    assert.equal(failures.length, 0, `broken types: ${failures.join(' | ')}`);
  });

  it('P3F-ESC-2: movie-detail meta/actions show no literal nested html', async () => {
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('movie-card'))
        .find(c => c.movie && c.movie.type === 'Movie');
      if (card) card.click();
    });
    await page.waitForTimeout(700);
    const detail = await page.evaluate(() => {
      const el = document.querySelector('movie-detail');
      const text = el ? el.textContent || '' : '';
      return {
        text: text.slice(0, 400),
        literalSpan: /<span[\s>]/.test(text),
        literalButton: /<button[\s>]/.test(text),
        literalDiv: /<div[\s>]/.test(text),
        doubleEscQuote: text.includes('&amp;quot;'),
        doubleEscLt: text.includes('&lt;'),
        hasIdBadge: text.includes('#0001'),
        hasTitle: text.includes('Tom & Jerry\'s "Greatest"')
      };
    });
    assert.ok(!detail.literalSpan && !detail.literalButton && !detail.literalDiv &&
      !detail.doubleEscQuote && !detail.doubleEscLt,
      `movie-detail must not show literal nested markup. Got: "${detail.text}" ` +
      `(literalSpan=${detail.literalSpan}, literalButton=${detail.literalButton}, ` +
      `literalDiv=${detail.literalDiv}, doubleEscQuote=${detail.doubleEscQuote})`);
    assert.ok(detail.hasIdBadge, `detail must show real #0001 badge text, got: "${detail.text}"`);
    assert.ok(detail.hasTitle, `detail must show real title, got: "${detail.text}"`);
    await page.evaluate(() => {
      const btn = document.querySelector('movie-detail #detailClose') ||
        document.querySelector('movie-detail [data-action="close"]');
      if (btn) btn.click();
    });
    await page.waitForTimeout(300);
  });

  it('P3F-ESC-3: selection sidebar items show no literal nested html', async () => {
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('movie-card'))
        .find(c => c.movie && c.movie.type === 'Movie');
      const btn = card && card.querySelector('[data-action="select"]');
      if (btn) btn.click();
    });
    await page.waitForTimeout(500);
    const sel = await page.evaluate(() => {
      const list = document.querySelector('selection-sidebar #selectionList');
      const text = list ? list.textContent || '' : '';
      return {
        text: text.slice(0, 400),
        literalDiv: /<div[\s>]/.test(text),
        literalSpan: /<span[\s>]/.test(text),
        doubleEscQuote: text.includes('&amp;quot;'),
        doubleEscLt: text.includes('&lt;'),
        hasId: text.includes('#0001'),
        hasYear: text.includes('2001')
      };
    });
    assert.ok(!sel.literalDiv && !sel.literalSpan && !sel.doubleEscQuote && !sel.doubleEscLt,
      `selection sidebar must not show literal nested markup. Got: "${sel.text}" ` +
      `(literalDiv=${sel.literalDiv}, literalSpan=${sel.literalSpan})`);
    assert.ok(sel.hasId, `selection must show real #0001, got: "${sel.text}"`);
    assert.ok(sel.hasYear, `selection must show real year 2001, got: "${sel.text}"`);
    await page.evaluate(() => {
      document.querySelector('selection-sidebar #clearAll')?.click();
      document.querySelector('selection-sidebar #closeSelection')?.click();
    });
    await page.waitForTimeout(300);
  });

  it('P3F-ESC-4: diagnostics panel shows no literal <div style> / double-escaped quotes', async () => {
    await page.evaluate(() => {
      document.body.style.overflow = '';
      document.querySelector('movie-detail #detailClose')?.click();
      document.querySelector('selection-sidebar #clearAll')?.click();
      document.querySelector('selection-sidebar #closeSelection')?.click();
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#loginBtn')?.click());
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn', { timeout: 5000 });
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
    await page.waitForSelector('#diagnosticsBtn:not(.hidden)', { timeout: 5000 });
    await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelector('#diagnosticsBtn')?.click());
    await page.waitForSelector('diagnostics-modal .diag-stat-card', { timeout: 8000 });
    await page.waitForTimeout(300);
    const diag = await page.evaluate(() => {
      const modal = document.querySelector('diagnostics-modal');
      const text = modal ? modal.textContent || '' : '';
      return {
        text: text.slice(0, 800),
        fullLength: text.length,
        literalDivStyle: /<div\s+style=/.test(text),
        literalDiv: /<div[\s>]/.test(text),
        doubleEscQuote: text.includes('&amp;quot;'),
        doubleEscLt: text.includes('&lt;'),
        doubleEscGt: text.includes('&gt;'),
        hasConflictTitle: text.includes('Tom & Jerry\'s "Greatest"'),
        hasSection: text.includes('تداخل اطلاعات'),
        hasInvalidFile: text.includes('bad file <name> & "quote".jpg')
      };
    });
    assert.ok(!diag.literalDivStyle && !diag.literalDiv,
      `diagnostics must not show literal <div> tags. Got: "${diag.text}" ` +
      `(literalDivStyle=${diag.literalDivStyle}, literalDiv=${diag.literalDiv})`);
    assert.ok(!diag.doubleEscQuote && !diag.doubleEscLt && !diag.doubleEscGt,
      `diagnostics must not show double-escaped entities. Got: "${diag.text}" ` +
      `(doubleEscQuote=${diag.doubleEscQuote}, doubleEscLt=${diag.doubleEscLt}, doubleEscGt=${diag.doubleEscGt})`);
    assert.ok(diag.hasSection, `diagnostics must render تداخل اطلاعات section, got: "${diag.text}"`);
    assert.ok(diag.hasConflictTitle,
      `diagnostics must show conflict title as real text (not JSON.stringify/escaped), got: "${diag.text}"`);
    assert.ok(diag.hasInvalidFile,
      `diagnostics must show invalid filename as real text, got: "${diag.text}"`);
  });
});

// ─── P3G — order detail poster must be a fixed thumbnail ────────────────────

describe('P3G — order view posters are fixed-size thumbnails', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many.slice(0, 5));
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 1);
    await page.click('#loginBtn');
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn');
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
    await page.waitForTimeout(400);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('FE-11 (F5): admin empty state renders the corrected string ("آیتمی", not "آیمی")', async () => {
    await page.waitForSelector('#adminPanel .admin-empty-text', { timeout: 5000 });
    const emptyText = await page.$eval('#adminPanel .admin-empty-text', el => el.textContent);
    assert.ok(emptyText.includes('هنوز آیتمی انتخاب نشده است'),
      `admin empty state must render "هنوز آیتمی انتخاب نشده است", got: "${emptyText}"`);
    assert.ok(!emptyText.includes('آیمی'),
      `admin empty state must not contain typo "آیمی", got: "${emptyText}"`);
  });

  it('P3G: order-detail poster renders ≤ thumbnail size and view stays on screen', async () => {
    // Inject an order with three full-size (600×900) posters — the stub's
    // /api/poster SVG is only 20×30 and would hide the missing-CSS bug.
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const big = 'data:image/svg+xml,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900">' +
        '<rect width="600" height="900" fill="#c23a3a"/>' +
        '<text x="300" y="460" font-size="48" fill="#fff" text-anchor="middle">FULL</text></svg>'
      );
      const order = {
        id: 'order-0001',
        number: 1,
        createdAt: new Date().toISOString(),
        createdBy: 'admin',
        movies: [
          { uid: '0001', id: '0001', title: 'Alpha', year: 2020, type: 'Movie', poster: big },
          { uid: '0002', id: '0002', title: 'Beta', year: 2021, type: 'Movie', poster: big },
          { uid: '0003', id: '0003', title: 'Gamma', year: 2022, type: 'Movie', poster: big }
        ]
      };
      store._set({ orders: [order] });
      store.viewOrder(order);
    });
    await page.waitForSelector('.order-detail-overlay.active .order-detail-movie-poster', { timeout: 5000 });
    await page.waitForTimeout(400);

    const metrics = await page.evaluate(() => {
      const posters = Array.from(document.querySelectorAll('.order-detail-movie-poster'));
      const boxes = posters.map(img => {
        const r = img.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) };
      });
      const overlay = document.querySelector('.order-detail-overlay');
      const detail = document.querySelector('.order-detail');
      const ov = overlay ? overlay.getBoundingClientRect() : null;
      const dt = detail ? detail.getBoundingClientRect() : null;
      const cssApplied = overlay && getComputedStyle(overlay).position === 'fixed';
      return {
        boxes,
        overlayPos: overlay ? getComputedStyle(overlay).position : null,
        detailMaxWidth: detail ? getComputedStyle(detail).maxWidth : null,
        cssApplied,
        overlayBox: ov && { w: Math.round(ov.width), h: Math.round(ov.height) },
        detailBox: dt && { w: Math.round(dt.width), h: Math.round(dt.height) },
        viewport: { w: window.innerWidth, h: window.innerHeight }
      };
    });

    // BEFORE screenshots (desktop + mobile width)
    await page.screenshot({ path: path.join(SHOTS_DIR, 'order-view-desktop.png'), fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'order-view-mobile.png'), fullPage: false });
    const mobileBoxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.order-detail-movie-poster')).map(img => {
        const r = img.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      })
    );
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForTimeout(200);

    const summary = `desktop=${JSON.stringify(metrics.boxes)} mobile=${JSON.stringify(mobileBoxes)} ` +
      `overlayPos=${metrics.overlayPos} detailMaxWidth=${metrics.detailMaxWidth} ` +
      `cssApplied=${metrics.cssApplied} detailBox=${JSON.stringify(metrics.detailBox)} ` +
      `shots=${SHOTS_DIR}`;

    assert.ok(metrics.cssApplied,
      `order-detail overlay CSS missing (regression from P1c 4777e40): ${summary}`);
    assert.equal(metrics.overlayPos, 'fixed', `overlay must be position:fixed: ${summary}`);
    for (const b of metrics.boxes) {
      assert.ok(b.w <= 80 && b.h <= 120,
        `desktop poster must be ≤80×120 thumbnail, got ${b.w}×${b.h}: ${summary}`);
    }
    for (const b of mobileBoxes) {
      assert.ok(b.w <= 80 && b.h <= 120,
        `mobile poster must be ≤80×120 thumbnail, got ${b.w}×${b.h}: ${summary}`);
    }
    assert.ok(metrics.detailBox && metrics.detailBox.w <= 640,
      `order-detail modal must be ≤640px wide, got ${JSON.stringify(metrics.detailBox)}: ${summary}`);
  });
});

// ─── CSP-SAN — full-app CSP sanity check ────────────────────────────────────

describe('CSP-SAN — zero CSP violations during full app walkthrough', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many);
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.__cspViolations = [];
    page.__pageErrors = [];
    page.__consoleErrors = [];
    page.on('securitypolicyviolation', (e) => {
      page.__cspViolations.push({ directive: e.violatedDirective, uri: e.blockedURI, sample: e.sample?.slice(0, 80) });
    });
    page.on('pageerror', (e) => page.__pageErrors.push(e.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') page.__consoleErrors.push(msg.text());
    });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 40);
    await page.waitForTimeout(500);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('CSP-SAN: customer + admin walkthrough — zero CSP violations / pageerrors / console errors', async () => {
    // ── Customer: browse, select, detail, search ──
    await page.evaluate(() => document.querySelectorAll('movie-card')[0].click());
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const btn = document.querySelector('movie-detail #detailSelect') || document.querySelector('movie-detail [data-action="select"]');
      if (btn) btn.click();
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const close = document.querySelector('movie-detail #detailClose') || document.querySelector('movie-detail [data-action="close"]');
      if (close) close.click();
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelectorAll('movie-card')[1].click());
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const close = document.querySelector('movie-detail #detailClose') || document.querySelector('movie-detail [data-action="close"]');
      if (close) close.click();
    });
    await page.waitForTimeout(300);

    await page.evaluate(() => {
      const input = document.querySelector('#searchInput') || document.querySelector('input[type="search"]') || document.querySelector('header input');
      if (input) { input.value = 'Movie 5'; input.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    await page.waitForTimeout(300);

    // ── Admin login ──
    await page.click('#loginBtn');
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn');
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
    await page.waitForSelector('#headerActions:not(.hidden)', { timeout: 5000 });
    await page.waitForTimeout(400);

    // ── Diagnostics modal ──
    await page.click('#diagnosticsBtn');
    await page.waitForSelector('diagnostics-modal .diag-stat-card', { timeout: 5000 });
    await page.click('#closeDiag');
    await page.waitForTimeout(300);

    // ── Add-movie modal (hits next-id) ──
    await page.click('#addMovieBtn');
    await page.waitForSelector('add-modal #addModalDialog', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(400);
    await page.click('add-modal #addCancelBtn');
    await page.waitForTimeout(300);

    // ── Assertions: Node-side collectors (window.__cspViolations was never set — old assert was vacuous) ──
    assert.equal(page.__cspViolations.length, 0,
      `CSP violations: ${JSON.stringify(page.__cspViolations)}`);
    assert.equal(page.__pageErrors.length, 0,
      `pageerrors: ${JSON.stringify(page.__pageErrors)}`);
    assert.equal(page.__consoleErrors.length, 0,
      `console errors: ${JSON.stringify(page.__consoleErrors)}`);
  });
});

// ─── FE-08 — 401 → customer mode + toast + login modal ──────────────────────

describe('FE-08 — 401 drops admin to customer with toast and login modal', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many, { denyAdmin: true });
    page = await browser.newPage();
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('FE-08: admin session + 401 → customer mode, Persian toast, login modal visible', async () => {
    // Pre-set admin session in localStorage before navigating, so the store
    // restores the admin role on page load.
    await page.goto(`http://localhost:${stub.port}/`);
    await page.evaluate(() => {
      localStorage.setItem('mc_adminSession', JSON.stringify({ token: 'test-token', role: 'admin', timestamp: Date.now() }));
    });
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 10);
    await page.waitForTimeout(500);

    // Confirm admin mode is active
    const beforeRole = await page.evaluate(() => {
      const ls = JSON.parse(localStorage.getItem('mc_adminSession') || '{}');
      return ls.role;
    });
    assert.equal(beforeRole, 'admin', 'precondition: role must be admin');

    // Make a direct POST to a 401-returning admin endpoint via the api wrapper
    // This simulates what happens when any admin API call gets a 401 response.
    const result = await page.evaluate(async () => {
      const mod = await import('/js/utils/api.js');
      const resp = await mod.api('/api/rescan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      return { status: resp.status };
    });
    assert.equal(result.status, 401, 'stub must return 401');
    await page.waitForTimeout(800);

    // Verify: localStorage must be cleared after 401 → customer
    const afterLs = await page.evaluate(() => localStorage.getItem('mc_adminSession'));
    assert.ok(!afterLs || afterLs === 'null', `localStorage must be cleared, got: ${afterLs}`);

    // Verify: Persian toast appeared
    const toastText = await page.evaluate(() => {
      const toasts = document.querySelectorAll('.toast');
      return Array.from(toasts).map(t => t.textContent).join(' | ');
    });
    assert.ok(toastText.includes('منقضی شده است'), `toast must mention expiry, got: "${toastText}"`);

    // Verify: login modal is visible
    const modalVisible = await page.evaluate(() => {
      const modal = document.querySelector('login-modal');
      return modal && modal.classList.contains('open');
    });
    assert.ok(modalVisible, 'login modal must be visible after 401');
  });
});

// ─── P3H — confirm-dialog animation + pre-line message (P1c CSS sweep) ──────

const P3H_SHOTS_DIR = process.env.KEEP_SHOTS
  ? path.join(__dirname, '..', '..', 'test-results', 'shots', 'p3h')
  : fs.mkdtempSync(path.join(os.tmpdir(), 'ui-test-shots-p3h-'));

describe('P3H — confirm modal keeps baseline animation and message white-space', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many.slice(0, 5));
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    fs.mkdirSync(P3H_SHOTS_DIR, { recursive: true });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 1);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P3H: confirm-dialog animates with modalIn and preserves message newlines', async () => {
    await page.evaluate(() => {
      const modal = document.getElementById('confirmModal');
      modal.show('سطر اول\n\nسطر دوم پس از خط خالی', 'عنوان آزمایشی', () => {}, () => {});
    });
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    await page.waitForTimeout(350);

    const metrics = await page.evaluate(() => {
      const dialog = document.querySelector('confirm-modal .modal-dialog');
      const msg = document.querySelector('confirm-modal .confirm-message');
      const cs = dialog ? getComputedStyle(dialog) : null;
      const ms = msg ? getComputedStyle(msg) : null;
      const r = dialog ? dialog.getBoundingClientRect() : null;
      return {
        animationName: cs ? cs.animationName : null,
        animationDuration: cs ? cs.animationDuration : null,
        animation: cs ? `${cs.animationName} ${cs.animationDuration} ${cs.animationTimingFunction}` : null,
        whiteSpace: ms ? ms.whiteSpace : null,
        messageText: msg ? msg.textContent : null,
        dialogBox: r && { w: Math.round(r.width), h: Math.round(r.height) },
        dialogVisible: !!(r && r.width > 0 && r.height > 0)
      };
    });

    await page.screenshot({ path: path.join(P3H_SHOTS_DIR, 'confirm-modal-open.png'), fullPage: false });
    fs.writeFileSync(
      path.join(P3H_SHOTS_DIR, 'metrics.txt'),
      `P3H confirm-modal metrics\n` +
      `animationName: ${metrics.animationName}\n` +
      `animationDuration: ${metrics.animationDuration}\n` +
      `animation: ${metrics.animation}\n` +
      `whiteSpace: ${metrics.whiteSpace}\n` +
      `dialogBox: ${JSON.stringify(metrics.dialogBox)}\n` +
      `dialogVisible: ${metrics.dialogVisible}\n`
    );

    const summary = JSON.stringify(metrics);

    assert.ok(metrics.dialogVisible,
      `confirm dialog must be visible: ${summary}`);
    assert.equal(metrics.animationName, 'modalIn',
      `confirm-dialog animation lost by P1c 4777e40 (never migrated to confirm-modal.js): ${summary}`);
    assert.ok(metrics.animationDuration.startsWith('0.3'),
      `confirm-dialog animation must be 0.3s: ${summary}`);
    assert.equal(metrics.whiteSpace, 'pre-line',
      `confirm-message white-space:pre-line lost by P1c 4777e40 (admin messages use \\n\\n): ${summary}`);
    assert.ok(metrics.messageText && metrics.messageText.includes('\n'),
      `message newlines must be preserved in DOM text: ${summary}`);
  });
});


// ─── P3I — FE-05: Series edit modal must not require a numeric ID ───────────

describe('P3I - Series edit modal (FE-05)', () => {
  let browser, stub, page;

  const seriesCatalog = [
    { uid: 'series:breaking bad', id: null, title: 'Breaking Bad', year: null, genres: [], type: 'Series', poster: '/api/poster/missing', imdbRating: null, plotSummary: null },
    { uid: '0001', id: '0001', title: 'Heat', year: 1995, genres: ['Action'], type: 'Movie', poster: '/api/poster/0001', imdbRating: null, plotSummary: null }
  ];

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(seriesCatalog);
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 2);
    // Admin login (cards re-render with edit buttons on role change)
    await page.click('#loginBtn');
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn');
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
    await page.waitForTimeout(500);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P3I: Series edit hides ID field, saves via PUT by-uid, movie identified by new title', async () => {
    // Open the Series edit modal from the card edit button
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('movie-card'))
        .find(c => (c.textContent || '').includes('Breaking Bad'));
      if (!card) throw new Error('series card not found');
      card.querySelector('[data-action="edit"]').click();
    });
    await page.waitForSelector('edit-modal:not(.hidden) #editForm', { timeout: 5000 });

    // ID field must not be present (Series have no numeric ID — FE-05)
    const idState = await page.evaluate(() => {
      const el = document.querySelector('#editId');
      return {
        present: !!el,
        required: el ? el.required : null,
        seriesFieldPresent: !!document.querySelector('#editTitle')
      };
    });
    assert.ok(idState.present === false,
      `Series edit modal must not render #editId (present=${idState.present})`);
    assert.ok(idState.required !== true,
      `ID field must not be required (required=${idState.required})`);
    assert.ok(idState.seriesFieldPresent, 'title field must still be present');

    // Change title only; save is gated by the in-app confirm dialog (D7/FE-14
    // replaced window.confirm), so confirm it before the PUT fires.
    await page.fill('#editTitle', 'Breaking Bad Extra');
    await page.click('#editSaveBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    await page.click('#confirmBtn');
    await page.waitForFunction(() => document.querySelector('edit-modal')?.classList.contains('hidden'),
      null, { timeout: 5000 });

    // Request must have hit PUT /api/movies/by-uid/series%3Abreaking%20bad
    const puts = stub.requests.filter(r => r.method === 'PUT');
    assert.equal(puts.length, 1, `exactly one PUT expected, got ${JSON.stringify(puts)}`);
    const put = puts[0];
    assert.ok(put.path.startsWith('/api/movies/by-uid/'),
      `Series save must use by-uid URL, got: ${put.path}`);
    assert.ok(decodeURIComponent(put.path).includes('series:breaking bad'),
      `by-uid URL must carry the series uid, got: ${put.path}`);
    assert.ok(!put.path.match(/\/api\/movies\/null/) && !put.path.match(/\/api\/movies\/$/),
      `must not call PUT /api/movies/null (FE-05), got: ${put.path}`);
    assert.equal(put.found, true, 'stub must find the series by uid');
    assert.equal(put.patch.title, 'Breaking Bad Extra');

    // Movie still identified by new title after loadCatalog() refresh
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('movie-card'));
      const hit = cards.find(c => (c.textContent || '').includes('Breaking Bad Extra'));
      const stale = cards.find(c => (c.textContent || '').includes('Breaking Bad') &&
        !(c.textContent || '').includes('Breaking Bad Extra'));
      return { hasNewTitle: !!hit, hasStaleTitle: !!stale };
    });
    assert.ok(after.hasNewTitle,
      'catalog must show the new Series title after save');
    assert.ok(!after.hasStaleTitle,
      'old Series title must be gone from the catalog after save');
  });

  it('P3I: Movie edit still shows required ID field (regression guard)', async () => {
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('movie-card'))
        .find(c => (c.textContent || '').includes('Heat'));
      if (!card) throw new Error('movie card not found');
      card.querySelector('[data-action="edit"]').click();
    });
    await page.waitForSelector('edit-modal:not(.hidden) #editForm', { timeout: 5000 });
    const idState = await page.evaluate(() => {
      const el = document.querySelector('#editId');
      return { present: !!el, required: el ? el.required : null };
    });
    assert.ok(idState.present, 'Movie edit must still render #editId');
    assert.equal(idState.required, true, 'Movie #editId must remain required');
    // Cancel without saving
    await page.click('#editCancelBtn');
    await page.waitForFunction(() => document.querySelector('edit-modal')?.classList.contains('hidden'),
      null, { timeout: 5000 });
  });
});

// ─── P4 — C8 listener & subscription hygiene ────────────────────────────────

describe('P4 — listener & subscription hygiene', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many.slice(0, 50));
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 10);
    await page.waitForTimeout(300);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P4-C8: mount/unmount grid 100× returns subscriber count and document listeners to baseline', async () => {
    const result = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');

      // Spy on document add/removeEventListener
      const origAdd = document.addEventListener.bind(document);
      const origRemove = document.removeEventListener.bind(document);
      let addCount = 0;
      let removeCount = 0;
      document.addEventListener = (...args) => { addCount++; return origAdd(...args); };
      document.removeEventListener = (...args) => { removeCount++; return origRemove(...args); };

      const baselineSubs = store.subscriberCount;
      const baselineAdd = addCount;
      const baselineRemove = removeCount;

      try {
        for (let i = 0; i < 100; i++) {
          const g = document.createElement('movie-grid');
          document.body.appendChild(g);
          await new Promise(r => setTimeout(r, 0));
          g.remove();
        }
      } finally {
        document.addEventListener = origAdd;
        document.removeEventListener = origRemove;
      }

      // Allow microtask notifies to flush
      await new Promise(r => setTimeout(r, 50));

      return {
        subsBefore: baselineSubs,
        subsAfter: store.subscriberCount,
        docAdds: addCount - baselineAdd,
        docRemoves: removeCount - baselineRemove,
        // movie-edit/movie-detail/keydown live on app-root, not per grid mount
        netDocListeners: (addCount - baselineAdd) - (removeCount - baselineRemove)
      };
    });

    assert.equal(result.subsAfter, result.subsBefore,
      `store subscribers must return to baseline: before=${result.subsBefore} after=${result.subsAfter}`);
    assert.ok(result.netDocListeners <= 0,
      `document listener leak: adds=${result.docAdds} removes=${result.docRemoves} net=${result.netDocListeners}`);
  });
});

// ─── P4 — role change: every visible card flips select → edit ──────────────

describe('P4 — role change flips every visible card select→edit', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many.slice(0, 40));
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 40);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P4-C4: every visible card switches select→edit on admin login; edit opens the right movie', async () => {
    // ── Before login (customer): every visible card must offer select only ──
    const before = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('movie-card'));
      return {
        count: cards.length,
        uids: cards.map(c => (c._movie || {}).uid),
        titles: cards.map(c => (c._movie || {}).title),
        ids: cards.map(c => String((c._movie || {}).id ?? '')),
        allSelect: cards.every(c =>
          c.querySelector('[data-action="select"]') && !c.querySelector('[data-action="edit"]')),
        editCount: cards.filter(c => c.querySelector('[data-action="edit"]')).length
      };
    });
    assert.ok(before.count >= 40, `expected ≥40 visible cards, got ${before.count}`);
    assert.ok(before.uids.every(Boolean), 'every visible card must expose its uid');
    assert.ok(before.allSelect,
      `before login every card must have select and no edit (editCount=${before.editCount})`);

    // ── Admin login ──
    await page.click('#loginBtn');
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn');
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
    await page.waitForTimeout(500);

    // ── After login: EVERY visible card must now offer edit only ──
    const after = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('movie-card'));
      return {
        count: cards.length,
        uids: cards.map(c => (c._movie || {}).uid),
        allEdit: cards.every(c =>
          c.querySelector('[data-action="edit"]') && !c.querySelector('[data-action="select"]')),
        leftoverSelect: cards.filter(c => c.querySelector('[data-action="select"]')).length,
        missingEdit: cards.filter(c => !c.querySelector('[data-action="edit"]')).length
      };
    });
    assert.equal(after.count, before.count,
      `card count must not change on login: before=${before.count} after=${after.count}`);
    assert.deepEqual(after.uids, before.uids,
      'same cards must remain in the same order (no grid rebuild on login)');
    assert.ok(after.allEdit,
      `every visible card must show edit and no select after login ` +
      `(leftoverSelect=${after.leftoverSelect} missingEdit=${after.missingEdit})`);

    // ── Click edit on a card that EXISTED BEFORE login → right movie in modal ──
    const idx = 0;
    const targetUid = before.uids[idx];
    const targetTitle = before.titles[idx];
    const targetId = before.ids[idx];
    const clicked = await page.evaluate((uid) => {
      const card = Array.from(document.querySelectorAll('movie-card'))
        .find(c => (c._movie || {}).uid === uid);
      if (!card) return false;
      card.querySelector('[data-action="edit"]').click();
      return true;
    }, targetUid);
    assert.ok(clicked, `pre-login card uid=${targetUid} must still exist after login`);
    await page.waitForSelector('edit-modal:not(.hidden) #editForm', { timeout: 5000 });

    const modal = await page.evaluate(() => ({
      title: (document.querySelector('#editTitle') || {}).value,
      id: (document.querySelector('#editId') || {}).value
    }));
    assert.equal(modal.title, targetTitle,
      `edit modal must show the title of the clicked movie ` +
      `(expected "${targetTitle}", got "${modal.title}")`);
    assert.equal(String(modal.id), targetId,
      `edit modal must show the id of the clicked movie ` +
      `(expected "${targetId}", got "${modal.id}")`);

    // Cancel without saving
    await page.click('#editCancelBtn');
    await page.waitForFunction(() => document.querySelector('edit-modal')?.classList.contains('hidden'),
      null, { timeout: 5000 });
  });
});

// ─── P5a — Persian search normalisation (FE-07) ────────────────────────────

describe('P5a - Persian search normalisation (FE-07)', () => {
  let browser, stub, page;

  const faCatalog = [
    { uid: '0001', id: '0001', title: 'کمدی', year: 2020, genres: ['کمدی'], type: 'Movie', poster: '/api/poster/0001', imdbRating: null, plotSummary: null },
    { uid: '0002', id: '0002', title: 'كمدي بزرگ', year: 2019, genres: ['کمدی'], type: 'Movie', poster: '/api/poster/0002', imdbRating: null, plotSummary: null },
    { uid: '0003', id: '0003', title: 'The Dark Knight', year: 2008, genres: ['اکشن'], type: 'Movie', poster: '/api/poster/0003', imdbRating: null, plotSummary: null },
    { uid: 'series:bb', id: null, title: 'Breaking Bad', year: null, genres: [], type: 'Series', poster: '/api/poster/missing', imdbRating: null, plotSummary: null }
  ];

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(faCatalog);
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 4);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  const typeQuery = async (q) => {
    await page.evaluate((q) => {
      const input = document.querySelector('#searchInput') ||
        document.querySelector('.search-input') || document.querySelector('header input');
      input.value = q;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, q);
    await page.waitForTimeout(500); // debounce 120ms + apply + grid update
  };
  const cardCount = () => page.evaluate(() => document.querySelectorAll('movie-card').length);

  it('P5a: Arabic-typed and Persian-typed کمدی queries each find both stored forms', async () => {
    await typeQuery('كمدي'); // Arabic Kaf + Arabic Yeh
    assert.equal(await cardCount(), 2,
      'Arabic-typed query must find both کمدی titles (stored Persian + stored Arabic)');
    await typeQuery('کمدی'); // Persian
    assert.equal(await cardCount(), 2,
      'Persian-typed query must find both کمدی titles');
    await typeQuery('');
  });

  it('P5a: ۲۰۲۰ finds year 2020; سریال finds Series; null finds nothing', async () => {
    await typeQuery('۲۰۲۰');
    assert.equal(await cardCount(), 1,
      'Persian-digit query ۲۰۲۰ must find the year-2020 item');
    await typeQuery('2020');
    assert.equal(await cardCount(), 1,
      'ASCII 2020 must find the same item');
    await typeQuery('سریال');
    assert.equal(await cardCount(), 1,
      'Persian type label سریال must find the Series');
    await typeQuery('null');
    assert.equal(await cardCount(), 0,
      'typing "null" must not match the Series (id/year are null — FE-07)');
    await typeQuery('');
    assert.equal(await cardCount(), 4,
      'clearing the query must restore all cards');
  });

  it('P5a: movie:updated / movie:added keep the search index fresh (hot patch)', async () => {
    // Hot title patch — the card text changes via state, but search reads the
    // precomputed index; a stale index would make "rises" match nothing.
    stub.broadcast('movie:updated', { movie: { uid: '0003', title: 'The Dark Knight Rises' } });
    await page.waitForTimeout(600);
    await typeQuery('rises');
    assert.equal(await cardCount(), 1,
      'search must find a hot-patched title (index rebuilt on movie:updated)');

    // Hot add — the new item must be searchable without a page reload
    stub.broadcast('movie:added', {
      movie: {
        uid: '0099', id: '0099', title: 'Newly Added Film', year: 2024,
        genres: ['اکشن'], type: 'Movie', poster: '/api/poster/0099',
        imdbRating: null, plotSummary: null
      }
    });
    await page.waitForTimeout(600);
    await typeQuery('added film');
    assert.equal(await cardCount(), 1,
      'a hot-added movie must be searchable without reload (index rebuilt on movie:added)');
    await typeQuery('');
  });
});

// ─── P4 — AC5 catalog:changed refresh without losing scroll ─────────────────

describe('P4 — AC5 catalog:changed refreshes grid without losing scroll', () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(many);
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 40);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P4-AC5: catalog:changed reloads within 1s and keeps scrollTop when list unchanged', async () => {
    // Scroll down to load more cards
    for (let i = 0; i < 8; i++) {
      await page.evaluate(() => (document.querySelector('#scrollSentinel') || document.body).scrollIntoView());
      await page.waitForTimeout(150);
    }
    const before = await page.evaluate(() => {
      let el = document.querySelector('#scrollSentinel'), sc = null;
      while (el && el !== document.documentElement) {
        const cs = getComputedStyle(el);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 5) { sc = el; break; }
        el = el.parentElement;
      }
      sc = sc || document.scrollingElement;
      return { cards: document.querySelectorAll('movie-card').length, scrollTop: Math.round(sc.scrollTop) };
    });

    // Mutate a title that is always in the first rendered batch
    // (Movie 400 has year 2024 → sorts first under year-DESC).
    const target = many.find(m => m.uid === '0400');
    target.title = 'Movie 400 Updated';
    stub.broadcast('catalog:changed', { added: 1, updated: 1, removed: 0 });

    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('movie-card'))
        .some(c => (c.textContent || '').includes('Movie 400 Updated')),
      null,
      { timeout: 4000 }
    );
    await page.waitForTimeout(300);

    const after = await page.evaluate(() => {
      let el = document.querySelector('#scrollSentinel'), sc = null;
      while (el && el !== document.documentElement) {
        const cs = getComputedStyle(el);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 5) { sc = el; break; }
        el = el.parentElement;
      }
      sc = sc || document.scrollingElement;
      return { cards: document.querySelectorAll('movie-card').length, scrollTop: Math.round(sc.scrollTop) };
    });

    assert.equal(after.cards, before.cards,
      `card count must be unchanged when list uids unchanged: ${before.cards} -> ${after.cards}`);
    assert.ok(Math.abs(after.scrollTop - before.scrollTop) < 50,
      `scrollTop must be preserved: ${before.scrollTop} -> ${after.scrollTop}`);
    target.title = 'Movie 400';
  });
});

// ─── P4 — AC4 restart resync (bootId) ───────────────────────────────────────

describe('P4 — AC4 customer selection survives server restart', () => {
  let browser, stub, page;

  const catalog3 = Array.from({ length: 3 }, (_, i) => {
    const id = String(i + 1).padStart(4, '0');
    return { uid: id, id, title: 'Pick ' + (i + 1), year: 2020, genres: ['Action'], type: 'Movie', poster: '/api/poster/' + id };
  });

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(catalog3, {
      bootId: 'boot-A',
      selectionOnAck: { updatedAt: null, movies: [] }
    });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 3);
    await page.waitForTimeout(500);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P4-AC4: after restart (new bootId) with empty server selection, client re-sends local selection', async () => {
    // Select all 3 cards
    await page.evaluate(() => {
      document.querySelectorAll('movie-card [data-action="select"]').forEach(btn => btn.click());
    });
    await page.waitForFunction(() => {
      return document.querySelectorAll('.movie-card.selected').length === 3;
    }, null, { timeout: 3000 });
    await page.waitForTimeout(400);

    const localCount = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.state.selectedMovies.length;
    });
    assert.equal(localCount, 3, `precondition: 3 selected, got ${localCount}`);

    // Simulate server restart: new bootId, empty selection, reconnect
    stub.wsState.bootId = 'boot-B';
    stub.wsState.selectionOnAck = { updatedAt: null, movies: [] };
    stub.wsState.received = [];

    await page.evaluate(async () => {
      const mod = await import('/js/realtime/sync-client.js');
      const syncClient = mod.default;
      syncClient.close();
      syncClient.connect(null);
    });

    // Client must re-send its local selection (server would accept it)
    await page.waitForFunction(() => {
      // observe via stub state on Node side — use a marker in the page instead
      return true;
    }, null, { timeout: 100 });

    // Wait for selection:update to arrive at the stub
    const deadline = Date.now() + 3000;
    let resent = null;
    while (Date.now() < deadline) {
      const upd = stub.wsState.received.find(m => m.type === 'selection:update');
      if (upd && Array.isArray(upd.payload.movies) && upd.payload.movies.length === 3) {
        resent = upd;
        break;
      }
      await new Promise(r => setTimeout(r, 100));
    }

    assert.ok(resent, `client must re-send selection:update after bootId change; received=${JSON.stringify(stub.wsState.received.map(m => m.type))}`);
    assert.equal(resent.payload.movies.length, 3, 're-sent selection must keep all 3 titles');

    const stillLocal = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.state.selectedMovies.length;
    });
    assert.equal(stillLocal, 3, `local selection must not be wiped by empty server state after restart, got ${stillLocal}`);
  });
});

// ─── P3 — Genre Sidebar, Catalog Toolbar, Empty States & List View ──────────

describe('P3 — Genre Sidebar, Catalog Toolbar, Empty States & List View', () => {
  let browser, stub, page;

  const p3Catalog = [
    { uid: '0001', id: '0001', title: 'Inception', year: 2010, genres: ['Action', 'Sci-Fi'], type: 'Movie', poster: '/api/poster/0001', imdbRating: 8.8, plotSummary: null },
    { uid: '0002', id: '0002', title: 'Interstellar', year: 2014, genres: ['Sci-Fi', 'Drama'], type: 'Movie', poster: '/api/poster/0002', imdbRating: 8.7, plotSummary: null },
    { uid: '0003', id: '0003', title: 'جدایی نادر از سیمین', year: 2011, genres: ['Drama'], type: 'Iranian', poster: '/api/poster/0003', imdbRating: 8.3, plotSummary: null },
    { uid: 'series:dark', id: null, title: 'Dark', year: 2017, genres: ['Sci-Fi'], type: 'Series', poster: '/api/poster/series-dark', imdbRating: 8.7, plotSummary: null }
  ];

  const p3Games = [
    { uid: 'game:god of war', title: 'God of War', platforms: ['PS4'], type: 'Game', poster: '/api/game-poster/gow' },
    { uid: 'game:spider-man 2', title: 'Spider-Man 2', platforms: ['PS5'], type: 'Game', poster: '/api/game-poster/sm2' }
  ];

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(p3Catalog, { games: p3Games });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 4);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P3-1: Genre Sidebar — Enter/Space activation, active category clearing, close affordance click, aria-pressed sync, no nested controls', async () => {
    // Verify initial ARIA state and absence of nested interactive controls
    const initialA11y = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('#genreList .genre-item'));
      const nestedInteractive = items.some(el =>
        el.querySelector('button, a, input, select, textarea, [role="button"], [tabindex]'));
      const allItem = items.find(el => (el.dataset.category || '') === '');
      return {
        count: items.length,
        allRoleAndTabindex: items.every(el => el.getAttribute('role') === 'button' && el.getAttribute('tabindex') === '0'),
        nestedInteractive,
        allPressed: allItem ? allItem.getAttribute('aria-pressed') : null,
        othersUnpressed: items.filter(el => el !== allItem).every(el => el.getAttribute('aria-pressed') === 'false')
      };
    });
    assert.ok(initialA11y.count >= 5, `expected genre items in sidebar, got ${initialA11y.count}`);
    assert.equal(initialA11y.allRoleAndTabindex, true, 'every .genre-item must have role="button" and tabindex="0"');
    assert.equal(initialA11y.nestedInteractive, false, '.genre-item must not contain nested interactive controls');
    assert.equal(initialA11y.allPressed, 'true', '"All Movies" item must initially have aria-pressed="true"');
    assert.equal(initialA11y.othersUnpressed, true, 'inactive genre items must have aria-pressed="false"');

    // Activate 'Iranian' category via Enter key
    await page.evaluate(() => {
      const item = document.querySelector('#genreList .genre-item[data-category="Iranian"]');
      item.focus();
      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 1);

    const afterEnter = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const irItem = document.querySelector('#genreList .genre-item[data-category="Iranian"]');
      const allItem = document.querySelector('#genreList .genre-item[data-category=""]');
      const closeEl = irItem ? irItem.querySelector('.genre-item-close') : null;
      return {
        selectedCategory: store.state.selectedCategory,
        irPressed: irItem ? irItem.getAttribute('aria-pressed') : null,
        allPressed: allItem ? allItem.getAttribute('aria-pressed') : null,
        closeTag: closeEl ? closeEl.tagName : null,
        closeAriaHidden: closeEl ? closeEl.getAttribute('aria-hidden') : null,
        nestedButtons: irItem ? irItem.querySelectorAll('button').length : -1
      };
    });
    assert.equal(afterEnter.selectedCategory, 'Iranian', 'Enter key must select Iranian category');
    assert.equal(afterEnter.irPressed, 'true', 'active category item must have aria-pressed="true"');
    assert.equal(afterEnter.allPressed, 'false', '"All Movies" must have aria-pressed="false" when a category is active');
    assert.equal(afterEnter.closeTag, 'SPAN', '.genre-item-close must be a non-button span');
    assert.equal(afterEnter.closeAriaHidden, 'true', '.genre-item-close must have aria-hidden="true"');
    assert.equal(afterEnter.nestedButtons, 0, 'active .genre-item must contain zero nested <button> elements');

    // Activate 'Sci-Fi' genre via Space key
    await page.evaluate(() => {
      const item = document.querySelector('#genreList .genre-item[data-category="Sci-Fi"]');
      item.focus();
      item.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 3);

    const afterSpace = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const scifiItem = document.querySelector('#genreList .genre-item[data-category="Sci-Fi"]');
      return {
        selectedCategory: store.state.selectedCategory,
        scifiPressed: scifiItem ? scifiItem.getAttribute('aria-pressed') : null
      };
    });
    assert.equal(afterSpace.selectedCategory, 'Sci-Fi', 'Space key must select Sci-Fi category');
    assert.equal(afterSpace.scifiPressed, 'true', 'Sci-Fi item must have aria-pressed="true"');

    // Click the close affordance (.genre-item-close) — must clear category without re-selecting parent category
    const closeResult = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      let selectCalls = 0;
      const origSelect = store.selectCategory.bind(store);
      store.selectCategory = (...args) => { selectCalls++; return origSelect(...args); };
      try {
        const closeEl = document.querySelector('#genreList .genre-item.active .genre-item-close');
        closeEl.click();
        await new Promise(r => setTimeout(r, 0));
      } finally {
        store.selectCategory = origSelect;
      }
      return {
        selectedCategory: store.state.selectedCategory,
        selectCalls,
        cards: document.querySelectorAll('movie-card').length
      };
    });
    assert.equal(closeResult.selectedCategory, null, 'clicking .genre-item-close must clear selectedCategory');
    assert.equal(closeResult.selectCalls, 0, 'clicking .genre-item-close must not call store.selectCategory');
    assert.equal(closeResult.cards, 4, 'clearing category via close affordance must restore all 4 movie cards');

    // Select a category again and clear via "All Movies" (data-category="") keyboard activation
    await page.evaluate(() => {
      const item = document.querySelector('#genreList .genre-item[data-category="Action"]');
      item.click();
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 1);
    await page.evaluate(() => {
      const allItem = document.querySelector('#genreList .genre-item[data-category=""]');
      allItem.focus();
      allItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 4);
  });

  it('P3-2: Catalog Toolbar — result counts in Movies & Games modes, search+category filters, clear-filters resets store & search input, Grid/List aria-pressed sync', async () => {
    // Unfiltered Movies mode count
    const moviesUnfiltered = await page.evaluate(() => ({
      bannerName: document.querySelector('#categoryBannerName')?.textContent.trim(),
      resultCount: document.querySelector('#catalogResultCount')?.textContent.trim(),
      clearHidden: document.querySelector('#clearCatalogFiltersBtn')?.hidden,
      gridPressed: document.querySelector('[data-view-mode="grid"]')?.getAttribute('aria-pressed'),
      listPressed: document.querySelector('[data-view-mode="list"]')?.getAttribute('aria-pressed')
    }));
    assert.equal(moviesUnfiltered.bannerName, 'همه فیلم‌ها');
    assert.equal(moviesUnfiltered.resultCount, '۴ فیلم');
    assert.equal(moviesUnfiltered.clearHidden, true, 'clear filters button must be hidden when no filter is active');
    assert.equal(moviesUnfiltered.gridPressed, 'true');
    assert.equal(moviesUnfiltered.listPressed, 'false');

    // Filter by category + search query
    await page.evaluate(() => {
      document.querySelector('#genreList .genre-item[data-category="Sci-Fi"]').click();
      const input = document.querySelector('search-bar .search-input');
      input.value = 'Interstellar';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 1);

    const moviesFiltered = await page.evaluate(() => ({
      bannerName: document.querySelector('#categoryBannerName')?.textContent.trim(),
      resultCount: document.querySelector('#catalogResultCount')?.textContent.trim(),
      clearHidden: document.querySelector('#clearCatalogFiltersBtn')?.hidden,
      inputValue: document.querySelector('search-bar .search-input')?.value
    }));
    assert.equal(moviesFiltered.bannerName, 'Sci-Fi');
    assert.equal(moviesFiltered.resultCount, '۱ از ۴ فیلم');
    assert.equal(moviesFiltered.clearHidden, false, 'clear filters button must be visible when filters are active');
    assert.equal(moviesFiltered.inputValue, 'Interstellar');

    // Click #clearCatalogFiltersBtn — must reset both Store filters and visible search input
    await page.click('#clearCatalogFiltersBtn');
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 4);

    const afterClear = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return {
        selectedCategory: store.state.selectedCategory,
        searchQuery: store.state.searchQuery,
        inputValue: document.querySelector('search-bar .search-input')?.value,
        resultCount: document.querySelector('#catalogResultCount')?.textContent.trim(),
        clearHidden: document.querySelector('#clearCatalogFiltersBtn')?.hidden
      };
    });
    assert.equal(afterClear.selectedCategory, null, 'clear filters must reset selectedCategory');
    assert.equal(afterClear.searchQuery, '', 'clear filters must reset searchQuery');
    assert.equal(afterClear.inputValue, '', 'clear filters must clear the visible search input value');
    assert.equal(afterClear.resultCount, '۴ فیلم');
    assert.equal(afterClear.clearHidden, true);

    // Switch to Games mode and verify Games result counts
    await page.click('#mediaModeToggle [data-mode="games"]');
    await page.waitForFunction(() => document.querySelectorAll('movie-card.game-card').length === 2);

    const gamesUnfiltered = await page.evaluate(() => ({
      bannerName: document.querySelector('#categoryBannerName')?.textContent.trim(),
      resultCount: document.querySelector('#catalogResultCount')?.textContent.trim()
    }));
    assert.equal(gamesUnfiltered.bannerName, 'همه بازی‌ها');
    assert.equal(gamesUnfiltered.resultCount, '۲ بازی');

    await page.evaluate(() => {
      document.querySelector('#genreList .genre-item[data-category="PS5"]').click();
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card.game-card').length === 1);

    const gamesFiltered = await page.evaluate(() => ({
      bannerName: document.querySelector('#categoryBannerName')?.textContent.trim(),
      resultCount: document.querySelector('#catalogResultCount')?.textContent.trim()
    }));
    assert.equal(gamesFiltered.bannerName, 'پلی‌استیشن ۵');
    assert.equal(gamesFiltered.resultCount, '۱ از ۲ بازی');

    // Switch back to Movies mode
    await page.click('#mediaModeToggle [data-mode="movies"]');
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 4);

    // Toggle List view and Grid view via toolbar buttons and verify aria-pressed + Store state
    await page.click('[data-view-mode="list"]');
    await page.waitForFunction(() => document.querySelector('movie-grid .movie-grid')?.classList.contains('list-view'));
    const listViewState = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return {
        viewMode: store.state.viewMode,
        hasListClass: document.querySelector('movie-grid .movie-grid')?.classList.contains('list-view'),
        gridPressed: document.querySelector('[data-view-mode="grid"]')?.getAttribute('aria-pressed'),
        listPressed: document.querySelector('[data-view-mode="list"]')?.getAttribute('aria-pressed')
      };
    });
    assert.equal(listViewState.viewMode, 'list');
    assert.equal(listViewState.hasListClass, true);
    assert.equal(listViewState.gridPressed, 'false');
    assert.equal(listViewState.listPressed, 'true');

    await page.click('[data-view-mode="grid"]');
    await page.waitForFunction(() => !document.querySelector('movie-grid .movie-grid')?.classList.contains('list-view'));
    const gridViewState = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return {
        viewMode: store.state.viewMode,
        hasListClass: document.querySelector('movie-grid .movie-grid')?.classList.contains('list-view'),
        gridPressed: document.querySelector('[data-view-mode="grid"]')?.getAttribute('aria-pressed'),
        listPressed: document.querySelector('[data-view-mode="list"]')?.getAttribute('aria-pressed')
      };
    });
    assert.equal(gridViewState.viewMode, 'grid');
    assert.equal(gridViewState.hasListClass, false);
    assert.equal(gridViewState.gridPressed, 'true');
    assert.equal(gridViewState.listPressed, 'false');
  });

  it('P3-3: Empty States — No Search Results, No Category/Platform Results, Empty Movies Library, Empty Games Library, and reset behavior', async () => {
    // 1. No Search Results + reset button
    await page.evaluate(() => {
      const input = document.querySelector('search-bar .search-input');
      input.value = 'NonExistentTitleXYZ';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForSelector('movie-grid .empty-state', { timeout: 5000 });

    const searchEmpty = await page.evaluate(() => ({
      title: document.querySelector('movie-grid .empty-state-title')?.textContent.trim(),
      btnText: document.querySelector('movie-grid .empty-state-reset-btn')?.textContent.trim()
    }));
    assert.equal(searchEmpty.title, 'نتیجه‌ای برای جستجوی شما یافت نشد');
    assert.equal(searchEmpty.btnText, 'پاک کردن جستجو و فیلترها');

    // Click empty-state reset button -> clears search and restores cards
    await page.click('movie-grid .empty-state-reset-btn');
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 4);
    const searchInputAfterReset = await page.evaluate(() => document.querySelector('search-bar .search-input')?.value);
    assert.equal(searchInputAfterReset, '', 'empty state reset must clear the search input');

    // 2. No Category Results in Movies mode ('Animation' has 0 items in p3Catalog) + reset button
    await page.evaluate(() => {
      document.querySelector('#genreList .genre-item[data-category="Animation"]').click();
    });
    await page.waitForSelector('movie-grid .empty-state', { timeout: 5000 });

    const catEmpty = await page.evaluate(() => ({
      title: document.querySelector('movie-grid .empty-state-title')?.textContent.trim(),
      btnText: document.querySelector('movie-grid .empty-state-reset-btn')?.textContent.trim()
    }));
    assert.equal(catEmpty.title, 'فیلمی در این دسته‌بندی یافت نشد');
    assert.equal(catEmpty.btnText, 'نمایش همه موارد');

    // Click empty-state reset button -> clears category and restores all 4 movies
    await page.click('movie-grid .empty-state-reset-btn');
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 4);

    // 3. No Platform Results in Games mode + reset button
    await page.click('#mediaModeToggle [data-mode="games"]');
    await page.waitForFunction(() => document.querySelectorAll('movie-card.game-card').length === 2);
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({ selectedCategory: 'PS5', filteredMovies: [] });
    });
    await page.waitForSelector('movie-grid .empty-state', { timeout: 5000 });

    const gamePlatEmpty = await page.evaluate(() => ({
      title: document.querySelector('movie-grid .empty-state-title')?.textContent.trim(),
      btnText: document.querySelector('movie-grid .empty-state-reset-btn')?.textContent.trim()
    }));
    assert.equal(gamePlatEmpty.title, 'بازی‌ای در این پلتفرم یافت نشد');
    assert.equal(gamePlatEmpty.btnText, 'نمایش همه موارد');

    await page.click('movie-grid .empty-state-reset-btn');
    await page.waitForFunction(() => document.querySelectorAll('movie-card.game-card').length === 2);

    // 4. Empty Games Library (totalGames === 0, no active filters) -> no reset button
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({ totalGames: 0, filteredMovies: [], selectedCategory: null, searchQuery: '' });
    });
    await page.waitForSelector('movie-grid .empty-state', { timeout: 5000 });

    const emptyGamesLib = await page.evaluate(() => ({
      title: document.querySelector('movie-grid .empty-state-title')?.textContent.trim(),
      hasResetBtn: Boolean(document.querySelector('movie-grid .empty-state-reset-btn'))
    }));
    assert.equal(emptyGamesLib.title, 'هنوز بازی‌ای در کاتالوگ ثبت نشده است');
    assert.equal(emptyGamesLib.hasResetBtn, false, 'empty games library without filters must not render a filter reset button');

    // Restore games count and switch back to Movies mode
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({ totalGames: 2 });
      store.setMediaMode('movies');
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 4);

    // 5. Empty Movies Library (totalMovies === 0, no active filters) -> no reset button
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({ totalMovies: 0, filteredMovies: [], selectedCategory: null, searchQuery: '' });
    });
    await page.waitForSelector('movie-grid .empty-state', { timeout: 5000 });

    const emptyMoviesLib = await page.evaluate(() => ({
      title: document.querySelector('movie-grid .empty-state-title')?.textContent.trim(),
      hasResetBtn: Boolean(document.querySelector('movie-grid .empty-state-reset-btn'))
    }));
    assert.equal(emptyMoviesLib.title, 'کاتالوگ فیلم خالی است');
    assert.equal(emptyMoviesLib.hasResetBtn, false, 'empty movies library without filters must not render a filter reset button');

    // Restore movies state
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({ totalMovies: 4 });
      store._applyFilters();
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length === 4);
  });

  it('P3-4: List View — customer selection and admin edit work for both Movies and Games without triggering movie-detail navigation', async () => {
    // Switch to List View
    await page.click('[data-view-mode="list"]');
    await page.waitForSelector('movie-grid .movie-grid.list-view', { timeout: 5000 });

    // Customer mode (Movies): click select button on first movie card in list view
    const movieSelectCustomer = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const card = document.querySelector('movie-grid .movie-grid.list-view movie-card');
      const btn = card.querySelector('[data-action="select"]');
      const cs = getComputedStyle(card.querySelector('.movie-card-overlay'));
      const rect = btn.getBoundingClientRect();
      btn.click();
      await new Promise(r => setTimeout(r, 0));
      const detailOpen = Boolean(document.querySelector('movie-detail:not(.hidden) #detailModal'));
      return {
        overlayDisplay: cs.display,
        btnVisible: rect.width > 0 && rect.height > 0,
        isSelected: store.isSelected(card.movie.uid),
        cardHasSelectedClass: card.classList.contains('selected'),
        detailHidden: !detailOpen
      };
    });
    assert.notEqual(movieSelectCustomer.overlayDisplay, 'none', 'list-view overlay must not be display:none');
    assert.equal(movieSelectCustomer.btnVisible, true, 'list-view select button must be rendered and visible');
    assert.equal(movieSelectCustomer.isSelected, true, 'clicking select in list view must select the movie');
    assert.equal(movieSelectCustomer.cardHasSelectedClass, true);
    assert.equal(movieSelectCustomer.detailHidden, true, 'clicking select in list view must not open movie-detail');

    // Customer mode (Games): switch to Games in List View and select a game card
    await page.click('#mediaModeToggle [data-mode="games"]');
    await page.waitForFunction(() => document.querySelectorAll('movie-grid .movie-grid.list-view movie-card.game-card').length === 2);

    const gameSelectCustomer = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const card = document.querySelector('movie-grid .movie-grid.list-view movie-card.game-card');
      const btn = card.querySelector('[data-action="select"]');
      btn.click();
      await new Promise(r => setTimeout(r, 0));
      const detailOpen = Boolean(document.querySelector('movie-detail:not(.hidden) #detailModal'));
      return {
        isSelected: store.isSelected(card.movie.uid),
        detailHidden: !detailOpen
      };
    });
    assert.equal(gameSelectCustomer.isSelected, true, 'clicking select on a game card in list view must select the game');
    assert.equal(gameSelectCustomer.detailHidden, true, 'clicking select on a game card in list view must not open movie-detail');

    // Log in as Admin and verify Edit action in List View for both Games and Movies without opening movie-detail
    await page.click('#loginBtn');
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn');
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
    await page.waitForTimeout(300);

    // Admin edit on Game card in List View
    await page.evaluate(() => {
      const card = document.querySelector('movie-grid .movie-grid.list-view movie-card.game-card');
      card.querySelector('[data-action="edit"]').click();
    });
    await page.waitForSelector('edit-modal:not(.hidden) #editForm', { timeout: 5000 });
    const gameEditCheck = await page.evaluate(() => {
      const detailOpen = Boolean(document.querySelector('movie-detail:not(.hidden) #detailModal'));
      return {
        editOpen: !document.querySelector('edit-modal').classList.contains('hidden'),
        detailHidden: !detailOpen
      };
    });
    assert.equal(gameEditCheck.editOpen, true, 'clicking edit on a game card in list view must open edit-modal');
    assert.equal(gameEditCheck.detailHidden, true, 'clicking edit on a game card in list view must not open movie-detail');
    await page.click('#editCancelBtn');
    await page.waitForFunction(() => document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });

    // Switch back to Movies mode in List View and verify Admin edit on Movie card
    await page.click('#mediaModeToggle [data-mode="movies"]');
    await page.waitForFunction(() => document.querySelectorAll('movie-grid .movie-grid.list-view movie-card:not(.game-card)').length === 4);

    await page.evaluate(() => {
      const card = document.querySelector('movie-grid .movie-grid.list-view movie-card');
      card.querySelector('[data-action="edit"]').click();
    });
    await page.waitForSelector('edit-modal:not(.hidden) #editForm', { timeout: 5000 });
    const movieEditCheck = await page.evaluate(() => {
      const detailOpen = Boolean(document.querySelector('movie-detail:not(.hidden) #detailModal'));
      return {
        editOpen: !document.querySelector('edit-modal').classList.contains('hidden'),
        detailHidden: !detailOpen
      };
    });
    assert.equal(movieEditCheck.editOpen, true, 'clicking edit on a movie card in list view must open edit-modal');
    assert.equal(movieEditCheck.detailHidden, true, 'clicking edit on a movie card in list view must not open movie-detail');
    await page.click('#editCancelBtn');
    await page.waitForFunction(() => document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
  });
});

// ─── Phase 4 — Persistent Selection, Selection Sidebar, Detail Modal & Copy/Print ──

describe('P4-Phase4 — Persistent Selection, Selection Sidebar, Detail Modal & Copy/Print', () => {
  let browser, stub, page;
  let gameGetCount = 0;

  const p4Catalog = [
    { uid: '0001', id: '0001', title: 'Inception', year: 2010, genres: ['Action', 'Sci-Fi'], type: 'Movie', poster: '/api/poster/0001', imdbRating: 8.8, plotSummary: 'A thief who steals corporate secrets through dream-sharing technology.' },
    { uid: '0002', id: '0002', title: 'Interstellar', year: 2014, genres: ['Sci-Fi', 'دوبله فارسی'], type: 'Movie', poster: '/api/poster/0002', imdbRating: 8.7, plotSummary: 'A team of explorers travel through a wormhole in space.' },
    { uid: 'series:dark', id: null, title: 'Dark', year: 2017, genres: ['Sci-Fi'], type: 'Series', poster: '/api/poster/series-dark', imdbRating: 8.7, plotSummary: 'A family saga with a supernatural twist.' }
  ];

  const p4Games = [
    { uid: 'game:god of war', title: 'God of War', platforms: ['PS4', 'PS5'], type: 'Game', poster: '/api/game-poster/gow' },
    { uid: 'game:spider-man 2', title: 'Spider-Man 2', platforms: ['PS5'], type: 'Game', poster: '/api/game-poster/sm2' }
  ];

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(p4Catalog, { games: p4Games });
    const context = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write']
    });
    page = await context.newPage();
    page.on('request', (req) => {
      if (req.url().endsWith('/api/games') && req.method() === 'GET') {
        gameGetCount++;
      }
    });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 3);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P4-UI-1: Cold-start movie/game selection persistence, race while games load, WS sync & zero unnecessary game fetch', async () => {
    // 1. No unnecessary /api/games request when no persisted game UID exists
    assert.equal(gameGetCount, 0, 'Must not fetch /api/games on boot when no game is selected');

    // 2. Select one movie ("0001") and one game ("game:god of war")
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.select('0001');
      await store.setMediaMode('games');
      store.select('game:god of war');
    });
    await page.waitForFunction(() => document.querySelectorAll('#selectionList .selection-item').length === 2);

    // 3. Reload application and remain in Movies mode
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 3);
    await page.waitForFunction(() => document.querySelectorAll('#selectionList .selection-item').length === 2);

    const reloadMoviesState = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return {
        mediaMode: store.state.mediaMode,
        selectedUids: store.state.selectedMovies.map(m => m.uid),
        sidebarUids: Array.from(document.querySelectorAll('#selectionList .selection-item')).map(el => el.dataset.uid),
        sidebarCount: document.querySelector('#selectionCount')?.textContent?.trim(),
        headerCount: document.querySelector('#customerSelectionCount')?.textContent?.trim()
      };
    });
    assert.equal(reloadMoviesState.mediaMode, 'movies', 'Must remain in movies mode after reload');
    assert.deepEqual(reloadMoviesState.selectedUids, ['0001', 'game:god of war'], 'Both movie and game must resolve in store.state.selectedMovies');
    assert.deepEqual(reloadMoviesState.sidebarUids, ['0001', 'game:god of war'], 'Selection Sidebar must display both movie and game in Movies mode');
    assert.equal(reloadMoviesState.sidebarCount, '2', 'Selection count badge must equal 2');
    assert.equal(reloadMoviesState.headerCount, '2', 'Header selection count badge must equal 2');

    // 4. Cold-start from localStorage (uninitialized server state) + selecting another movie while /api/games is still in flight
    stub.wsState.bootId = 'boot-p4-cold';
    stub.wsState.selectionOnAck = { updatedAt: null, movies: [] };

    let releaseGames;
    const gamesGate = new Promise(r => { releaseGames = r; });
    await page.route('**/api/games', async (route) => {
      await gamesGate;
      await route.continue();
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 3);

    // Select movie "0002" while /api/games is still in flight
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.select('0002');
    });

    releaseGames();
    await page.waitForFunction(async () => {
      const { store } = await import('/js/store.js');
      return store.state.selectedMovies.length === 3;
    });
    await page.unroute('**/api/games');
    await page.waitForTimeout(100);

    const afterSlowLoad = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return {
        selectedUids: store.state.selectedMovies.map(m => m.uid),
        sidebarUids: Array.from(document.querySelectorAll('#selectionList .selection-item')).map(el => el.dataset.uid),
        sidebarCount: document.querySelector('#selectionCount')?.textContent?.trim(),
        localStorageUids: JSON.parse(localStorage.getItem('mc_selectedMovies') || '[]')
      };
    });
    assert.deepEqual(afterSlowLoad.selectedUids, ['0001', 'game:god of war', '0002'], 'Selecting a movie while games load must not drop persisted game UID');
    assert.deepEqual(afterSlowLoad.sidebarUids, ['0001', 'game:god of war', '0002'], 'Sidebar must list all 3 items in tick order');
    assert.equal(afterSlowLoad.sidebarCount, '3');
    assert.deepEqual(afterSlowLoad.localStorageUids, ['0001', 'game:god of war', '0002']);
    assert.deepEqual(stub.wsState.selectionOnAck.movies.map(m => m.uid), ['0001', 'game:god of war', '0002'], 'WebSocket sync must receive all 3 items');

    // 5. Switch between Movies and Games modes without losing selections
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      await store.setMediaMode('games');
      await store.setMediaMode('movies');
    });
    const afterSwitch = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.state.selectedMovies.map(m => m.uid);
    });
    assert.deepEqual(afterSwitch, ['0001', 'game:god of war', '0002']);
  });

  it('P4-UI-2: Selection Sidebar — semantic sibling buttons, keyboard/click detail open, remove isolation, incremental DOM & desktop/mobile reopening', async () => {
    // Verify semantic sibling buttons and zero nested interactive controls
    const domCheck = await page.evaluate(() => {
      const item = document.querySelector('#selectionList .selection-item[data-uid="0001"]');
      const detailBtn = item?.querySelector('button.selection-item-detail[type="button"][data-action="detail"]');
      const removeBtn = item?.querySelector('button.selection-item-remove[type="button"][data-action="remove"]');
      const nestedInteractive = item ? item.querySelectorAll('button button, button a, [role="button"] button').length : -1;
      return {
        itemTag: item?.tagName,
        itemRole: item?.getAttribute('role'),
        hasDetailBtn: Boolean(detailBtn),
        hasRemoveBtn: Boolean(removeBtn),
        detailAria: detailBtn?.getAttribute('aria-label') || '',
        removeAria: removeBtn?.getAttribute('aria-label') || '',
        nestedInteractive
      };
    });
    assert.equal(domCheck.itemTag, 'DIV');
    assert.equal(domCheck.itemRole, null, '.selection-item must not have role="button"');
    assert.equal(domCheck.hasDetailBtn, true);
    assert.equal(domCheck.hasRemoveBtn, true);
    assert.ok(domCheck.detailAria.includes('مشاهده جزئیات') && domCheck.detailAria.includes('Inception'));
    assert.ok(domCheck.removeAria.includes('حذف') && domCheck.removeAria.includes('Inception'));
    assert.equal(domCheck.nestedInteractive, 0, 'Must have zero nested interactive elements');

    // Incremental DOM check: store node ref for 0001, remove 0002 via remove button, verify 0001 node ref is preserved and detail modal did NOT open
    await page.evaluate(() => {
      window.__item0001Ref = document.querySelector('#selectionList .selection-item[data-uid="0001"]');
      const remove0002 = document.querySelector('#selectionList .selection-item[data-uid="0002"] [data-action="remove"]');
      remove0002.click();
    });
    await page.waitForFunction(() => document.querySelectorAll('#selectionList .selection-item').length === 2);
    const afterRemoveCheck = await page.evaluate(() => {
      const md = document.querySelector('movie-detail');
      return {
        sameNodeRef: document.querySelector('#selectionList .selection-item[data-uid="0001"]') === window.__item0001Ref,
        detailOpen: Boolean(md && !md.classList.contains('hidden') && md.querySelector('#detailModal'))
      };
    });
    assert.equal(afterRemoveCheck.sameNodeRef, true, '_updateList must preserve existing .selection-item DOM nodes incrementally');
    assert.equal(afterRemoveCheck.detailOpen, false, 'Clicking remove button must never open the Detail Modal');

    // Keyboard Enter/Space activation on .selection-item-detail opens Detail Modal for that item
    await page.focus('#selectionList .selection-item[data-uid="game:god of war"] [data-action="detail"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('movie-detail:not(.hidden) #detailModal', { timeout: 5000 });
    const openedTitle = await page.evaluate(() => document.querySelector('#detailTitle')?.textContent?.trim());
    assert.equal(openedTitle, 'God of War', 'Activating detail button on game item must open Detail Modal for God of War');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('movie-detail').classList.contains('hidden'));

    // Desktop collapse and reopen via #customerSelectionBtn
    await page.click('#closeSelection');
    const desktopCollapsed = await page.evaluate(() => ({
      collapsed: document.querySelector('#selectionSidebar').classList.contains('collapsed'),
      btnVisible: getComputedStyle(document.querySelector('#customerSelectionBtn')).display !== 'none',
      btnExpanded: document.querySelector('#customerSelectionBtn').getAttribute('aria-expanded')
    }));
    assert.equal(desktopCollapsed.collapsed, true);
    assert.equal(desktopCollapsed.btnVisible, true, '#customerSelectionBtn must remain visible on desktop so collapsed sidebar can be reopened');
    assert.equal(desktopCollapsed.btnExpanded, 'false');

    await page.click('#customerSelectionBtn');
    const desktopReopened = await page.evaluate(() => ({
      collapsed: document.querySelector('#selectionSidebar').classList.contains('collapsed'),
      btnExpanded: document.querySelector('#customerSelectionBtn').getAttribute('aria-expanded')
    }));
    assert.equal(desktopReopened.collapsed, false);
    assert.equal(desktopReopened.btnExpanded, 'true');

    // Mobile drawer focus restoration when closed via #closeSelection
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(100);
    await page.click('#customerSelectionBtn');
    await page.waitForFunction(() => document.querySelector('#selectionSidebar').classList.contains('open'));
    await page.click('#closeSelection');
    await page.waitForFunction(() => !document.querySelector('#selectionSidebar').classList.contains('open'));
    const focusedId = await page.evaluate(() => document.activeElement?.id);
    assert.equal(focusedId, 'customerSelectionBtn', 'Closing mobile selection drawer must restore focus to #customerSelectionBtn');

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForTimeout(100);
    // Ensure sidebar is open on desktop for subsequent tests
    const isCollapsed = await page.evaluate(() => document.querySelector('#selectionSidebar').classList.contains('collapsed'));
    if (isCollapsed) await page.click('#customerSelectionBtn');
  });

  it('P4-UI-3: Detail Modal — responsive 2-column/1-column layout, getBadge metadata, in-place selection sync & subscription cleanup', async () => {
    await page.click('.media-mode-btn[data-mode="movies"]');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('movie-card')).some(c => c.movie?.uid === '0002'));

    const baseSubs = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.subscriberCount;
    });

    // Open Movie "0002" (Interstellar — has دوبله فارسی genre)
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('movie-card')).find(c => c.movie?.uid === '0002');
      card.click();
    });
    await page.waitForSelector('movie-detail:not(.hidden) #detailModal', { timeout: 5000 });

    const modalDesktopCheck = await page.evaluate(() => {
      const modal = document.querySelector('#detailModal');
      const posterCol = document.querySelector('.movie-detail-poster-col');
      const badge = document.querySelector('.movie-detail-badge');
      const selectBtn = document.querySelector('#detailSelect');
      window.__selectBtnRef = selectBtn;
      return {
        flexDir: getComputedStyle(modal).flexDirection,
        posterColWidth: posterCol ? Math.round(parseFloat(getComputedStyle(posterCol).width)) : 0,
        badgeText: badge ? badge.textContent.trim() : '',
        selectType: selectBtn?.getAttribute('type'),
        ariaPressedBefore: selectBtn?.getAttribute('aria-pressed')
      };
    });
    assert.equal(modalDesktopCheck.flexDir, 'row', 'Desktop Detail Modal must use row (two-column) layout');
    assert.ok(modalDesktopCheck.posterColWidth >= 240 && modalDesktopCheck.posterColWidth <= 260, `Poster column width should be 240-260px, got ${modalDesktopCheck.posterColWidth}`);
    assert.equal(modalDesktopCheck.badgeText, 'دوبله فارسی', 'Detail Modal must display getBadge language/type badge');
    assert.equal(modalDesktopCheck.selectType, 'button');
    assert.equal(modalDesktopCheck.ariaPressedBefore, 'false');

    // Toggle selection inside modal and verify in-place button update + focus preservation
    await page.focus('#detailSelect');
    await page.click('#detailSelect');
    const afterToggleInModal = await page.evaluate(() => {
      const selectBtn = document.querySelector('#detailSelect');
      return {
        sameElement: selectBtn === window.__selectBtnRef,
        stillFocused: document.activeElement === selectBtn,
        ariaPressed: selectBtn?.getAttribute('aria-pressed'),
        text: selectBtn?.textContent?.trim()
      };
    });
    assert.equal(afterToggleInModal.sameElement, true, 'Toggling #detailSelect must update button in place without replacing DOM node');
    assert.equal(afterToggleInModal.stillFocused, true, 'Focus must remain on #detailSelect after toggling');
    assert.equal(afterToggleInModal.ariaPressed, 'true');
    assert.equal(afterToggleInModal.text, '✓ انتخاب شده');

    // External selection change updates #detailSelect while modal is open
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.deselect('0002');
    });
    await page.waitForFunction(() => document.querySelector('#detailSelect')?.getAttribute('aria-pressed') === 'false');

    // Mobile single-column layout check
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(100);
    const mobileModalCheck = await page.evaluate(() => {
      const modal = document.querySelector('#detailModal');
      return {
        flexDir: getComputedStyle(modal).flexDirection,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    });
    assert.equal(mobileModalCheck.flexDir, 'column', 'Mobile Detail Modal must stack into single column');
    assert.equal(mobileModalCheck.overflowX, false, 'Mobile Detail Modal must not cause horizontal overflow');

    // Close modal with Escape and verify zero subscription leak
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('movie-detail').classList.contains('hidden'));
    const subsAfterClose = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.subscriberCount;
    });
    assert.equal(subsAfterClose, baseSubs, 'Closing Detail Modal must release its Store subscription');

    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForTimeout(100);
    const isCollapsed = await page.evaluate(() => document.querySelector('#selectionSidebar').classList.contains('collapsed'));
    if (isCollapsed) await page.click('#customerSelectionBtn');
  });

  it('P4-UI-4: Selection Sidebar Copy and Print buttons preserve FE-06 output contract', async () => {
    const isCollapsed = await page.evaluate(() => document.querySelector('#selectionSidebar').classList.contains('collapsed'));
    if (isCollapsed) await page.click('#customerSelectionBtn');

    // Select Movie ("0001"), Series ("series:dark"), and Game ("game:god of war")
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.clearSelection();
      store.select('0001');
      store.select('series:dark');
      store.select('game:god of war');
    });
    await page.waitForFunction(() => document.querySelectorAll('#selectionList .selection-item').length === 3);

    // Click #copySelectionBtn in Selection Sidebar
    await page.click('#copySelectionBtn');
    await page.waitForTimeout(150);
    const copiedLines = await page.evaluate(async () => {
      const txt = await navigator.clipboard.readText();
      return txt.trim().split(/\r?\n/);
    });
    assert.deepEqual(copiedLines, ['0001', 'Dark', 'God of War'], '#copySelectionBtn must copy exact idOrTitle lines');

    // Click #printSelectionBtn in Selection Sidebar and inspect popup
    const popupPromise = page.waitForEvent('popup');
    await page.click('#printSelectionBtn');
    const popup = await popupPromise;
    await popup.waitForSelector('pre', { timeout: 5000 });
    const printInfo = await popup.evaluate(() => ({
      dir: document.documentElement.getAttribute('dir'),
      lang: document.documentElement.getAttribute('lang'),
      lines: (document.querySelector('pre')?.textContent || '').trim().split(/\r?\n/)
    }));
    await popup.close();

    assert.equal(printInfo.dir, 'rtl');
    assert.equal(printInfo.lang, 'fa');
    assert.deepEqual(printInfo.lines, ['0001 - Inception', 'Dark', 'God of War'], '#printSelectionBtn must preserve FE-06 print output lines');
  });

  it('P4-UI-5 — S-1 recovery: transient /api/games failure during cold start preserves game UID and resolves on bounded retry', async () => {
    await page.evaluate(() => {
      localStorage.setItem('mc_selectedMovies', JSON.stringify(['0001', 'game:god of war']));
    });

    stub.wsState.bootId = 'boot-p4-s1';
    stub.wsState.selectionOnAck = { updatedAt: null, movies: [] };

    let gamesInterceptCount = 0;
    const routeHandler = async (route) => {
      gamesInterceptCount += 1;
      if (gamesInterceptCount === 1) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Transient failure' })
        });
      } else {
        await route.continue();
      }
    };

    await page.route('**/api/games', routeHandler);
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 3);

      // Bounded retry (250ms first retry) should recover and resolve both movie + game in Movies mode
      await page.waitForFunction(() => {
        const items = document.querySelectorAll('#selectionList .selection-item');
        return items.length === 2;
      }, { timeout: 5000 });

      const recoveredState = await page.evaluate(async () => {
        const { store } = await import('/js/store.js');
        return {
          persisted: JSON.parse(localStorage.getItem('mc_selectedMovies') || '[]'),
          selectedUids: store.state.selectedMovies.map(m => m.uid),
          gamesLoaded: store._gamesLoaded,
          pendingSync: store._pendingSelectionSync
        };
      });

      assert.ok(gamesInterceptCount >= 2, 'should have retried /api/games after initial 500 failure');
      assert.deepEqual(recoveredState.persisted, ['0001', 'game:god of war']);
      assert.deepEqual(recoveredState.selectedUids, ['0001', 'game:god of war']);
      assert.equal(recoveredState.gamesLoaded, true);
      assert.equal(recoveredState.pendingSync, false);
    } finally {
      await page.unroute('**/api/games', routeHandler);
    }
  });
});

// ─── Phase 5, Step 4 — Admin Drawer & Navigation (P5-AUDIT-04) ───────────────

describe('P5-Step4 — Admin Drawer & Navigation (Mobile & Desktop)', () => {
  let browser, stub, page;

  const p5Catalog = [
    { uid: '0001', id: '0001', title: 'Inception', year: 2010, genres: ['Action', 'Sci-Fi'], type: 'Movie', poster: '/api/poster/0001', imdbRating: 8.8, plotSummary: null },
    { uid: '0002', id: '0002', title: 'Interstellar', year: 2014, genres: ['Sci-Fi', 'Drama'], type: 'Movie', poster: '/api/poster/0002', imdbRating: 8.7, plotSummary: null },
    { uid: 'series:dark', id: null, title: 'Dark', year: 2017, genres: ['Sci-Fi'], type: 'Series', poster: '/api/poster/series-dark', imdbRating: 8.7, plotSummary: null }
  ];

  const p5Games = [
    { uid: 'game:god of war', title: 'God of War', platforms: ['PS4', 'PS5'], type: 'Game', poster: '/api/game-poster/gow' }
  ];

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(p5Catalog, { games: p5Games });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 3);

    // Log in as Admin
    await page.click('#loginBtn');
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn');
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P5-S4-1: Desktop Admin Drawer — close button collapses panel & restores focus, #adminPanelBtn toggles expand/collapse without mobile overlay or state reset', async () => {
    // Seed live customer selection and active category filter to verify navigation/selection integrity
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({
        adminSelectionUpdatedAt: Date.now(),
        adminSelection: [
          { uid: '0001', id: '0001', title: 'Inception', year: 2010, type: 'Movie', poster: '/api/poster/0001' },
          { uid: 'series:dark', id: null, title: 'Dark', year: 2017, type: 'Series', poster: '/api/poster/series-dark' }
        ]
      });
      store.selectCategory('Sci-Fi');
    });
    await page.waitForFunction(() => document.querySelectorAll('#adminPanel .admin-selection-item').length === 2);

    // Verify initial desktop expanded state & button type="button" integrity
    const initialDesktop = await page.evaluate(() => {
      const panel = document.querySelector('#adminPanel');
      const closeBtn = panel?.querySelector('#closeAdminPanel');
      const headerBtn = document.querySelector('#adminPanelBtn');
      const nonSubmitBtnsWithoutType = Array.from(
        panel.querySelectorAll('button:not([type="submit"])')
      ).filter(btn => btn.getAttribute('type') !== 'button').map(btn => btn.id || btn.className);
      return {
        hidden: panel.classList.contains('hidden'),
        collapsed: panel.classList.contains('collapsed'),
        width: Math.round(panel.getBoundingClientRect().width),
        hasCloseBtn: Boolean(closeBtn),
        closeBtnType: closeBtn?.getAttribute('type'),
        closeBtnAria: closeBtn?.getAttribute('aria-label'),
        headerExpanded: headerBtn?.getAttribute('aria-expanded'),
        headerActive: headerBtn?.classList.contains('active'),
        overlayActive: document.querySelector('#overlay')?.classList.contains('active'),
        nonSubmitBtnsWithoutType
      };
    });

    assert.equal(initialDesktop.hidden, false);
    assert.equal(initialDesktop.collapsed, false, 'Admin Panel must start expanded on desktop after login');
    assert.equal(initialDesktop.width, 320, 'Desktop Admin Panel width must be 320px when expanded');
    assert.equal(initialDesktop.hasCloseBtn, true, 'Admin Panel header must render #closeAdminPanel');
    assert.equal(initialDesktop.closeBtnType, 'button');
    assert.equal(initialDesktop.closeBtnAria, 'بستن پنل مدیر');
    assert.equal(initialDesktop.headerExpanded, 'true');
    assert.equal(initialDesktop.headerActive, true);
    assert.equal(initialDesktop.overlayActive, false, 'Mobile overlay must never activate on desktop');
    assert.deepEqual(initialDesktop.nonSubmitBtnsWithoutType, [], 'All non-submit buttons in Admin Panel must have type="button"');

    // Click #closeAdminPanel on desktop -> collapses panel and restores focus to #adminPanelBtn
    await page.click('#closeAdminPanel');
    await page.waitForFunction(() => {
      const panel = document.querySelector('#adminPanel');
      return panel.classList.contains('collapsed') && Math.round(panel.getBoundingClientRect().width) === 0;
    });

    const afterDesktopClose = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const panel = document.querySelector('#adminPanel');
      const headerBtn = document.querySelector('#adminPanelBtn');
      return {
        collapsed: panel.classList.contains('collapsed'),
        width: Math.round(panel.getBoundingClientRect().width),
        headerExpanded: headerBtn.getAttribute('aria-expanded'),
        headerActive: headerBtn.classList.contains('active'),
        focusedId: document.activeElement?.id,
        overlayActive: document.querySelector('#overlay')?.classList.contains('active'),
        adminSelectionUids: store.state.adminSelection.map(m => m.uid),
        selectedCategory: store.state.selectedCategory
      };
    });

    assert.equal(afterDesktopClose.collapsed, true);
    assert.equal(afterDesktopClose.width, 0, 'Collapsed desktop Admin Panel must have 0 width');
    assert.equal(afterDesktopClose.headerExpanded, 'false');
    assert.equal(afterDesktopClose.headerActive, false);
    assert.equal(afterDesktopClose.focusedId, 'adminPanelBtn', 'Closing desktop Admin Panel via #closeAdminPanel must restore focus to #adminPanelBtn');
    assert.equal(afterDesktopClose.overlayActive, false);
    assert.deepEqual(afterDesktopClose.adminSelectionUids, ['0001', 'series:dark'], 'Closing Admin Panel must preserve customer selection');
    assert.equal(afterDesktopClose.selectedCategory, 'Sci-Fi', 'Closing Admin Panel must preserve selected category');

    // Click #adminPanelBtn on desktop -> re-expands panel
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => {
      const panel = document.querySelector('#adminPanel');
      return !panel.classList.contains('collapsed') && Math.round(panel.getBoundingClientRect().width) === 320;
    });

    const afterDesktopReopen = await page.evaluate(() => {
      const panel = document.querySelector('#adminPanel');
      const headerBtn = document.querySelector('#adminPanelBtn');
      return {
        collapsed: panel.classList.contains('collapsed'),
        width: Math.round(panel.getBoundingClientRect().width),
        headerExpanded: headerBtn.getAttribute('aria-expanded'),
        headerActive: headerBtn.classList.contains('active'),
        overlayActive: document.querySelector('#overlay')?.classList.contains('active')
      };
    });

    assert.equal(afterDesktopReopen.collapsed, false);
    assert.equal(afterDesktopReopen.width, 320);
    assert.equal(afterDesktopReopen.headerExpanded, 'true');
    assert.equal(afterDesktopReopen.headerActive, true);
    assert.equal(afterDesktopReopen.overlayActive, false);

    // Click #adminPanelBtn again on desktop -> collapses panel, then click again -> re-expands
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('collapsed'));
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('collapsed'));
  });

  it('P5-S4-2: Mobile & Tablet Admin Drawer — #closeAdminPanel, #overlay click, and Escape key close drawer, restore focus, and preserve customer selection & navigation state', async () => {
    // First collapse on desktop to prove mobile drawer still opens at full width when resizing from a collapsed desktop state
    await page.click('#closeAdminPanel');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('collapsed'));

    // Resize to mobile viewport (375x812)
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(100);

    const mobileInitial = await page.evaluate(() => {
      const panel = document.querySelector('#adminPanel');
      const headerBtn = document.querySelector('#adminPanelBtn');
      const overlay = document.querySelector('#overlay');
      return {
        open: panel.classList.contains('open'),
        headerExpanded: headerBtn.getAttribute('aria-expanded'),
        headerActive: headerBtn.classList.contains('active'),
        overlayActive: overlay.classList.contains('active')
      };
    });
    assert.equal(mobileInitial.open, false);
    assert.equal(mobileInitial.headerExpanded, 'false');
    assert.equal(mobileInitial.headerActive, false);
    assert.equal(mobileInitial.overlayActive, false);

    // 1. Open mobile Admin Drawer via #adminPanelBtn and close via #closeAdminPanel
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('open'));

    const mobileOpened = await page.evaluate(() => {
      const panel = document.querySelector('#adminPanel');
      const headerBtn = document.querySelector('#adminPanelBtn');
      const overlay = document.querySelector('#overlay');
      return {
        open: panel.classList.contains('open'),
        width: Math.round(panel.getBoundingClientRect().width),
        headerExpanded: headerBtn.getAttribute('aria-expanded'),
        headerActive: headerBtn.classList.contains('active'),
        overlayActive: overlay.classList.contains('active')
      };
    });
    assert.equal(mobileOpened.open, true);
    assert.ok(mobileOpened.width >= 280, `Mobile Admin Drawer must render at full drawer width (>=280px), got ${mobileOpened.width}`);
    assert.equal(mobileOpened.headerExpanded, 'true');
    assert.equal(mobileOpened.headerActive, true);
    assert.equal(mobileOpened.overlayActive, true);

    await page.click('#closeAdminPanel');
    await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('open'));

    const afterCloseBtn = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return {
        open: document.querySelector('#adminPanel').classList.contains('open'),
        overlayActive: document.querySelector('#overlay').classList.contains('active'),
        headerExpanded: document.querySelector('#adminPanelBtn').getAttribute('aria-expanded'),
        focusedId: document.activeElement?.id,
        adminSelectionUids: store.state.adminSelection.map(m => m.uid),
        selectedCategory: store.state.selectedCategory,
        mediaMode: store.state.mediaMode
      };
    });
    assert.equal(afterCloseBtn.open, false, '#closeAdminPanel must close the mobile Admin Drawer');
    assert.equal(afterCloseBtn.overlayActive, false, 'Closing mobile Admin Drawer must deactivate #overlay');
    assert.equal(afterCloseBtn.headerExpanded, 'false');
    assert.equal(afterCloseBtn.focusedId, 'adminPanelBtn', 'Closing mobile Admin Drawer via #closeAdminPanel must restore focus to #adminPanelBtn');
    assert.deepEqual(afterCloseBtn.adminSelectionUids, ['0001', 'series:dark'], 'Customer selection must remain intact after closing mobile drawer');
    assert.equal(afterCloseBtn.selectedCategory, 'Sci-Fi', 'Category filter must remain intact after closing mobile drawer');
    assert.equal(afterCloseBtn.mediaMode, 'movies');

    // 2. Open mobile Admin Drawer and close via #overlay click
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('open'));
    await page.evaluate(() => document.querySelector('#overlay').click());
    await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('open'));

    const afterOverlayClick = await page.evaluate(() => ({
      open: document.querySelector('#adminPanel').classList.contains('open'),
      overlayActive: document.querySelector('#overlay').classList.contains('active'),
      focusedId: document.activeElement?.id
    }));
    assert.equal(afterOverlayClick.open, false, 'Clicking #overlay must close the mobile Admin Drawer');
    assert.equal(afterOverlayClick.overlayActive, false);
    assert.equal(afterOverlayClick.focusedId, 'adminPanelBtn');

    // 3. Open mobile Admin Drawer and close via Escape key
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('open'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('open'));

    const afterEscape = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return {
        open: document.querySelector('#adminPanel').classList.contains('open'),
        overlayActive: document.querySelector('#overlay').classList.contains('active'),
        focusedId: document.activeElement?.id,
        adminSelectionUids: store.state.adminSelection.map(m => m.uid),
        selectedCategory: store.state.selectedCategory
      };
    });
    assert.equal(afterEscape.open, false, 'Pressing Escape must close the mobile Admin Drawer');
    assert.equal(afterEscape.overlayActive, false);
    assert.equal(afterEscape.focusedId, 'adminPanelBtn');
    assert.deepEqual(afterEscape.adminSelectionUids, ['0001', 'series:dark']);
    assert.equal(afterEscape.selectedCategory, 'Sci-Fi');

    // Restore desktop viewport and expand Admin Panel
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForTimeout(100);
    const isCollapsed = await page.evaluate(() => document.querySelector('#adminPanel').classList.contains('collapsed'));
    if (isCollapsed) await page.click('#adminPanelBtn');
    await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('collapsed'));
  });
});

// ─── Phase 5, Step 5 — Admin Panel Structure, Scrolling & Role Isolation ─────

describe('P5-Step5 — Admin Panel Structure, Scrolling, Incremental Updates & Role Isolation', () => {
  let browser, stub, context, page;

  const s5Catalog = Array.from({ length: 6 }, (_, i) => {
    const id = String(i + 1).padStart(4, '0');
    return {
      uid: id,
      id,
      title: `Catalog Movie ${i + 1}`,
      year: 2018 + i,
      genres: ['Action', 'Sci-Fi'],
      type: 'Movie',
      poster: `/api/poster/${id}`,
      imdbRating: 8.1,
      plotSummary: null
    };
  });

  const s5Games = [
    { uid: 'game:elden ring', title: 'Elden Ring', platforms: ['PS4', 'PS5'], type: 'Game', poster: '/api/game-poster/er' }
  ];

  const s5Trash = Array.from({ length: 5 }, (_, i) => ({
    id: String(500 + i),
    uid: `090${i}`,
    title: `Deleted Film ${i + 1}`,
    type: 'Movie',
    originalPaths: [`Movies/Action/090${i}- Deleted ${i + 1}.jpg`],
    deletedBy: 'admin',
    deletedAt: new Date(Date.UTC(2026, 8, i + 1, 10, 0, 0)).toISOString()
  }));

  const s5Orders = Array.from({ length: 4 }, (_, i) => ({
    id: `order-s5-${i + 1}`,
    number: i + 1,
    status: i === 0 ? 'new' : i === 1 ? 'preparing' : 'done',
    createdAt: new Date(Date.UTC(2026, 8, 10 + i, 12, 0, 0)).toISOString(),
    createdBy: 'admin',
    movies: [s5Catalog[0], s5Catalog[1]]
  }));

  async function loginAsAdmin() {
    const alreadyAdmin = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.state.role === 'admin';
    });
    if (alreadyAdmin) return;
    await page.click('#loginBtn');
    await page.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
    await page.fill('#username', 'admin');
    await page.fill('#password', 'password123');
    await page.click('#submitBtn');
    await page.waitForSelector('#adminPanel:not(.hidden)', { timeout: 5000 });
  }

  async function logoutToCustomer() {
    const isAdmin = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.state.role === 'admin';
    });
    if (!isAdmin) return;
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.logout();
    });
    await page.waitForSelector('#adminPanel.hidden', { state: 'attached', timeout: 5000 });
  }

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(s5Catalog, { games: s5Games, trash: s5Trash });
    context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    page = await context.newPage();
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 6);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P5-S5-1: Scroll & Reachability — single scroll container, logical section order, no crushed list, sticky header, desktop 1280x720 and mobile 375x667', async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAsAdmin();
    await page.waitForSelector('#trashList .admin-trash-item', { timeout: 5000 });

    // Seed 5 live selected items and 4 saved orders alongside 5 trash entries
    await page.evaluate(async ({ movies, orders }) => {
      const { store } = await import('/js/store.js');
      store._set({
        adminSelectionUpdatedAt: Date.now(),
        adminSelection: movies,
        orders
      });
    }, { movies: s5Catalog.slice(0, 5), orders: s5Orders });

    await page.waitForFunction(() =>
      document.querySelectorAll('#adminSelectionList .admin-selection-item').length === 5 &&
      document.querySelectorAll('#orderList .order-card').length === 4
    );

    const desktopLayout = await page.evaluate(() => {
      const host = document.querySelector('#adminPanel');
      const panel = host.querySelector('.admin-panel');
      const header = panel.querySelector('.admin-panel-header');
      const selectionSection = panel.querySelector('.admin-selection-section');
      const selectionList = panel.querySelector('#adminSelectionList');
      const toolsSection = panel.querySelector('.admin-panel-add-movie');
      const addBtn = panel.querySelector('#addMovieBtn');
      const pwBtn = panel.querySelector('#changePasswordBtn');
      const orderPanel = panel.querySelector('order-panel');
      const orderList = panel.querySelector('#orderList');
      const trashSection = panel.querySelector('.admin-trash');
      const trashList = panel.querySelector('#trashList');

      const hostStyle = getComputedStyle(host);
      const panelStyle = getComputedStyle(panel);
      const selListStyle = getComputedStyle(selectionList);
      const trashListStyle = getComputedStyle(trashList);
      const orderListStyle = getComputedStyle(orderList);

      // Verify logical DOM order via vertical positions
      const selTop = selectionSection.getBoundingClientRect().top;
      const toolsTop = toolsSection.getBoundingClientRect().top;
      const ordersTop = orderPanel.getBoundingClientRect().top;
      const trashTop = trashSection.getBoundingClientRect().top;

      const addRect = addBtn.getBoundingClientRect();
      const pwRect = pwBtn.getBoundingClientRect();
      const btnGap = Math.round(pwRect.top - addRect.bottom);

      // Scroll to bottom of .admin-panel and verify sticky header + trash reachability
      panel.scrollTop = panel.scrollHeight;
      const scrolledTop = panel.scrollTop;
      const headerAfterScroll = header.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const lastTrashRect = trashList.lastElementChild.getBoundingClientRect();

      // Reset scroll for clean subsequent assertions
      panel.scrollTop = 0;

      return {
        borderInlineEndWidth: parseFloat(hostStyle.borderInlineEndWidth),
        borderInlineStartWidth: parseFloat(hostStyle.borderInlineStartWidth),
        panelOverflowY: panelStyle.overflowY,
        selListOverflowY: selListStyle.overflowY,
        trashListOverflowY: trashListStyle.overflowY,
        orderListOverflowY: orderListStyle.overflowY,
        selListHeight: Math.round(selectionList.getBoundingClientRect().height),
        orderLogical: selTop < toolsTop && toolsTop < ordersTop && ordersTop < trashTop,
        btnGap,
        horizontalOverflow: panel.scrollWidth > panel.clientWidth + 1,
        scrollable: panel.scrollHeight > panel.clientHeight,
        scrolledTop,
        stickyHeaderPinned: Math.abs(headerAfterScroll.top - panelRect.top) <= 2,
        lastTrashReachable: lastTrashRect.bottom <= panelRect.bottom + 2 && lastTrashRect.top >= panelRect.top
      };
    });

    assert.ok(desktopLayout.borderInlineEndWidth >= 1, 'Desktop Admin Panel must have an inner seam border (border-inline-end)');
    assert.equal(desktopLayout.borderInlineStartWidth, 0, 'Desktop Admin Panel must not draw a border on the outer viewport edge');
    assert.ok(['auto', 'scroll'].includes(desktopLayout.panelOverflowY), '.admin-panel must be the single vertical scroll container');
    assert.equal(desktopLayout.selListOverflowY, 'visible', '#adminSelectionList must not create a nested scroll trap');
    assert.equal(desktopLayout.trashListOverflowY, 'visible', '#trashList must not create a nested scroll trap');
    assert.equal(desktopLayout.orderListOverflowY, 'visible', '#orderList must not create a nested scroll trap');
    assert.ok(desktopLayout.selListHeight > 220, `Selection list with 5 items must not be crushed to 100px, got ${desktopLayout.selListHeight}px`);
    assert.equal(desktopLayout.orderLogical, true, 'Sections must appear in order: Customer Selection -> Admin Tools -> Saved Orders -> Trash');
    assert.ok(desktopLayout.btnGap >= 4, `Add and Change Password buttons must have a visible vertical gap, got ${desktopLayout.btnGap}px`);
    assert.equal(desktopLayout.horizontalOverflow, false, 'Desktop Admin Panel must have no horizontal overflow');
    assert.equal(desktopLayout.scrollable, true, 'Populated Admin Panel should scroll vertically at 1280x720');
    assert.ok(desktopLayout.scrolledTop > 0, 'Admin Panel must scroll down smoothly');
    assert.equal(desktopLayout.stickyHeaderPinned, true, 'Sticky Admin Panel header must stay pinned while scrolling');
    assert.equal(desktopLayout.lastTrashReachable, true, 'Last Trash item must be reachable by scrolling .admin-panel');

    // Verify collapsed desktop Admin Panel removes seam border
    await page.click('#closeAdminPanel');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('collapsed'));
    const collapsedBorder = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#adminPanel')).borderInlineEndWidth));
    assert.equal(collapsedBorder, 0, 'Collapsed desktop Admin Panel must not retain a seam border');

    // Mobile viewport 375x667: open Admin Drawer and verify single-scroll reachability & no horizontal overflow
    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForTimeout(100);
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('open'));

    const mobileLayout = await page.evaluate(() => {
      const host = document.querySelector('#adminPanel');
      const panel = host.querySelector('.admin-panel');
      const header = panel.querySelector('.admin-panel-header');
      const selectionList = panel.querySelector('#adminSelectionList');
      const trashList = panel.querySelector('#trashList');
      const hostWidth = Math.round(host.getBoundingClientRect().width);

      panel.scrollTop = panel.scrollHeight;
      const scrolledTop = panel.scrollTop;
      const panelRect = panel.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      const lastTrashRect = trashList.lastElementChild.getBoundingClientRect();
      panel.scrollTop = 0;

      return {
        hostWidth,
        maxExpectedWidth: Math.min(340, Math.round(window.innerWidth * 0.88) + 2),
        selListHeight: Math.round(selectionList.getBoundingClientRect().height),
        horizontalOverflow: panel.scrollWidth > panel.clientWidth + 1,
        scrolledTop,
        stickyHeaderPinned: Math.abs(headerRect.top - panelRect.top) <= 2,
        lastTrashReachable: lastTrashRect.bottom <= panelRect.bottom + 2 && lastTrashRect.top >= panelRect.top
      };
    });

    assert.ok(mobileLayout.hostWidth >= 280 && mobileLayout.hostWidth <= mobileLayout.maxExpectedWidth,
      `Mobile Admin Drawer width must stay within responsive drawer bounds even after desktop collapse, got ${mobileLayout.hostWidth}px`);
    assert.ok(mobileLayout.selListHeight > 220, `Mobile selection list must not be crushed, got ${mobileLayout.selListHeight}px`);
    assert.equal(mobileLayout.horizontalOverflow, false, 'Mobile Admin Drawer must have no horizontal overflow');
    assert.ok(mobileLayout.scrolledTop > 0, 'Mobile Admin Drawer must scroll vertically');
    assert.equal(mobileLayout.stickyHeaderPinned, true, 'Mobile Admin Drawer sticky header must stay pinned');
    assert.equal(mobileLayout.lastTrashReachable, true, 'Mobile Admin Drawer must reach bottom Trash items');

    // Close mobile drawer and restore desktop
    await page.click('#closeAdminPanel');
    await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('open'));
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(100);
    const stillCollapsed = await page.evaluate(() => document.querySelector('#adminPanel').classList.contains('collapsed'));
    if (stillCollapsed) await page.click('#adminPanelBtn');
    await page.waitForFunction(() => {
      const panel = document.querySelector('#adminPanel');
      return !panel.classList.contains('collapsed') && Math.round(panel.getBoundingClientRect().width) === 320;
    });
  });

  it('P5-S5-2: DOM ID Uniqueness — #selectionList/#selectionCount belong solely to <selection-sidebar>; Admin uses #adminSelectionList/#adminSelectionCount', async () => {
    await loginAsAdmin();

    const idCheck = await page.evaluate(() => {
      const selLists = Array.from(document.querySelectorAll('#selectionList'));
      const selCounts = Array.from(document.querySelectorAll('#selectionCount'));
      const adminLists = Array.from(document.querySelectorAll('#adminSelectionList'));
      const adminCounts = Array.from(document.querySelectorAll('#adminSelectionCount'));
      return {
        selListCount: selLists.length,
        selListOwner: selLists[0]?.closest('selection-sidebar, admin-panel')?.tagName || null,
        selCountCount: selCounts.length,
        selCountOwner: selCounts[0]?.closest('selection-sidebar, admin-panel')?.tagName || null,
        adminListCount: adminLists.length,
        adminListOwner: adminLists[0]?.closest('selection-sidebar, admin-panel')?.tagName || null,
        adminCountCount: adminCounts.length,
        adminCountOwner: adminCounts[0]?.closest('selection-sidebar, admin-panel')?.tagName || null,
        adminCountText: adminCounts[0]?.textContent?.trim(),
        saveDisabled: document.querySelector('#saveOrderBtn')?.disabled,
        clearDisabled: document.querySelector('#clearBtn')?.disabled
      };
    });

    assert.equal(idCheck.selListCount, 1, 'Exactly one #selectionList must exist in DOM');
    assert.equal(idCheck.selListOwner, 'SELECTION-SIDEBAR');
    assert.equal(idCheck.selCountCount, 1, 'Exactly one #selectionCount must exist in DOM');
    assert.equal(idCheck.selCountOwner, 'SELECTION-SIDEBAR');
    assert.equal(idCheck.adminListCount, 1, 'Exactly one #adminSelectionList must exist in DOM');
    assert.equal(idCheck.adminListOwner, 'ADMIN-PANEL');
    assert.equal(idCheck.adminCountCount, 1, 'Exactly one #adminSelectionCount must exist in DOM');
    assert.equal(idCheck.adminCountOwner, 'ADMIN-PANEL');
    assert.equal(idCheck.adminCountText, '5');
    assert.equal(idCheck.saveDisabled, false);
    assert.equal(idCheck.clearDisabled, false);
  });

  it('P5-S5-3: Incremental Live Selection Updates — preserves DOM node identity & scrollTop, patches metadata, handles broken poster fallback & empty state', async () => {
    await loginAsAdmin();

    const brokenRoute = async (route) => {
      await route.fulfill({ status: 404, body: 'Not Found' });
    };
    await page.route('**/api/poster/broken-*', brokenRoute);

    try {
      // Seed 3 initial items
      await page.evaluate(async (items) => {
        const { store } = await import('/js/store.js');
        store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: items });
      }, [s5Catalog[0], s5Catalog[1], s5Catalog[2]]);

      await page.waitForFunction(() => document.querySelectorAll('#adminSelectionList .admin-selection-item').length === 3);

      // Capture DOM node references and scroll partway down .admin-panel
      const beforeScroll = await page.evaluate(() => {
        const panel = document.querySelector('#adminPanel .admin-panel');
        panel.scrollTop = 140;
        window.__row1 = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="0001"]');
        window.__row2 = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="0002"]');
        return panel.scrollTop;
      });
      assert.ok(beforeScroll >= 100, `Precondition: .admin-panel must be scrolled, got ${beforeScroll}`);

      // Add a valid 4th item, remove 0003, keep 0001 unchanged, and mutate 0002 metadata
      const updated0002 = { ...s5Catalog[1], title: 'Interstellar Revised', year: 2025, id: '9992', type: 'Series' };
      await page.evaluate(async (items) => {
        const { store } = await import('/js/store.js');
        store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: items });
      }, [s5Catalog[0], updated0002, s5Catalog[3]]);

      await page.waitForFunction(() =>
        document.querySelector('#adminSelectionList .admin-selection-item[data-uid="0004"]') &&
        !document.querySelector('#adminSelectionList .admin-selection-item[data-uid="0003"]')
      );

      const afterPatch = await page.evaluate(() => {
        const panel = document.querySelector('#adminPanel .admin-panel');
        const rows = Array.from(document.querySelectorAll('#adminSelectionList .admin-selection-item'));
        const row1 = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="0001"]');
        const row2 = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="0002"]');
        return {
          uids: rows.map(r => r.dataset.uid),
          row1SameNode: row1 === window.__row1,
          row2SameNode: row2 === window.__row2,
          row2Title: row2?.querySelector('.admin-selection-title')?.textContent?.trim(),
          row2Meta: row2?.querySelector('.admin-selection-meta')?.textContent?.trim(),
          row2Id: row2?.querySelector('.admin-selection-id')?.textContent?.trim(),
          scrollTop: panel.scrollTop,
          countText: document.querySelector('#adminSelectionCount')?.textContent?.trim()
        };
      });

      assert.deepEqual(afterPatch.uids, ['0001', '0002', '0004'], 'Order and membership must match updated selection');
      assert.equal(afterPatch.row1SameNode, true, 'Unaffected row 0001 must retain exact DOM node identity');
      assert.equal(afterPatch.row2SameNode, true, 'Metadata-updated row 0002 must patch in place without node replacement');
      assert.equal(afterPatch.row2Title, 'Interstellar Revised');
      assert.ok(afterPatch.row2Meta.includes('2025') && afterPatch.row2Meta.includes('Series'),
        `Updated meta must reflect year/type change, got "${afterPatch.row2Meta}"`);
      assert.equal(afterPatch.row2Id, '#9992');
      assert.ok(Math.abs(afterPatch.scrollTop - beforeScroll) <= 2,
        `Admin panel scrollTop must be preserved across live selection updates (${beforeScroll} -> ${afterPatch.scrollTop})`);
      assert.equal(afterPatch.countText, '3');

      // Insert a dynamically added Game item with a broken poster -> delegated error handler must hide poster
      const brokenItem = {
        uid: 'game:broken',
        id: null,
        title: 'Broken Poster Game',
        type: 'Game',
        platforms: ['PS5'],
        poster: '/api/poster/broken-404'
      };
      await page.evaluate(async (items) => {
        const { store } = await import('/js/store.js');
        store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: items });
      }, [s5Catalog[0], updated0002, brokenItem]);

      await page.waitForFunction(() => {
        const img = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="game:broken"] .admin-selection-poster');
        return img && img.style.display === 'none';
      }, null, { timeout: 5000 });

      const afterBroken = await page.evaluate(() => {
        const rowBroken = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="game:broken"]');
        return {
          brokenMeta: rowBroken?.querySelector('.admin-selection-meta')?.textContent?.trim(),
          brokenPosterDisplay: rowBroken?.querySelector('.admin-selection-poster')?.style.display,
          row1SameNode: document.querySelector('#adminSelectionList .admin-selection-item[data-uid="0001"]') === window.__row1
        };
      });
      assert.equal(afterBroken.brokenMeta, 'PS5');
      assert.equal(afterBroken.brokenPosterDisplay, 'none', 'Dynamically inserted broken poster must hide via delegated error handler');
      assert.equal(afterBroken.row1SameNode, true, 'Unaffected row 0001 must still retain DOM node identity');

      // Update Game platforms & replace broken poster with valid poster -> poster must become visible again
      const fixedItem = { ...brokenItem, platforms: ['PS4', 'PS5'], poster: '/api/poster/0004' };
      await page.evaluate(async (items) => {
        const { store } = await import('/js/store.js');
        store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: items });
      }, [s5Catalog[0], updated0002, fixedItem]);

      await page.waitForFunction(() => {
        const meta = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="game:broken"] .admin-selection-meta');
        return meta && meta.textContent.includes('PS4') && meta.textContent.includes('PS5');
      });

      const afterFix = await page.evaluate(() => {
        const img = document.querySelector('#adminSelectionList .admin-selection-item[data-uid="game:broken"] .admin-selection-poster');
        return { posterDisplay: img?.style.display, posterSrc: img?.getAttribute('src') };
      });
      assert.equal(afterFix.posterSrc, '/api/poster/0004');
      assert.notEqual(afterFix.posterDisplay, 'none', 'Updating poster src to a valid image must restore poster visibility');

      // Empty selection renders .admin-empty and disables Save/Clear buttons
      await page.evaluate(async () => {
        const { store } = await import('/js/store.js');
        store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: [] });
      });
      await page.waitForSelector('#adminSelectionList .admin-empty', { timeout: 5000 });

      const emptyState = await page.evaluate(() => ({
        rows: document.querySelectorAll('#adminSelectionList .admin-selection-item').length,
        hasEmpty: Boolean(document.querySelector('#adminSelectionList .admin-empty')),
        countText: document.querySelector('#adminSelectionCount')?.textContent?.trim(),
        saveDisabled: document.querySelector('#saveOrderBtn')?.disabled,
        clearDisabled: document.querySelector('#clearBtn')?.disabled
      }));
      assert.equal(emptyState.rows, 0);
      assert.equal(emptyState.hasEmpty, true);
      assert.equal(emptyState.countText, '0');
      assert.equal(emptyState.saveDisabled, true);
      assert.equal(emptyState.clearDisabled, true);
    } finally {
      await page.unroute('**/api/poster/broken-*', brokenRoute);
    }
  });

  it('P5-S5-4: Admin Shortcut Isolation — Ctrl+B toggles Admin Drawer without mutating selectionSidebarOpen; Ctrl+Shift+C does not copy customer selection in Admin mode', async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await logoutToCustomer();

    // Spy on store.copySelectedIds and select 1 customer item
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.clearSelection();
      store.select('0001');
      if (!store.state.selectionSidebarOpen) store.toggleSelectionSidebar();
      window.__copyCalls = 0;
      window.__origCopy = store.copySelectedIds.bind(store);
      store.copySelectedIds = () => { window.__copyCalls += 1; };
    });
    await page.waitForFunction(() => document.querySelectorAll('#selectionList .selection-item').length === 1);

    try {
      // Customer Ctrl+Shift+C works
      await page.keyboard.press('Control+Shift+C');
      await page.waitForTimeout(50);
      assert.equal(await page.evaluate(() => window.__copyCalls), 1, 'Customer Ctrl+Shift+C must still invoke copySelectedIds');

      // Customer Ctrl+B toggles selectionSidebarOpen
      await page.keyboard.press('Control+b');
      await page.waitForFunction(async () => !(await import('/js/store.js')).store.state.selectionSidebarOpen);
      await page.keyboard.press('Control+b');
      await page.waitForFunction(async () => (await import('/js/store.js')).store.state.selectionSidebarOpen);

      // Switch to Admin mode with selectionSidebarOpen === true
      await loginAsAdmin();

      // Desktop Admin Ctrl+B collapses and re-expands #adminPanel without mutating selectionSidebarOpen
      await page.keyboard.press('Control+b');
      await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('collapsed'));
      let sidebarOpen = await page.evaluate(async () => (await import('/js/store.js')).store.state.selectionSidebarOpen);
      assert.equal(sidebarOpen, true, 'Admin desktop Ctrl+B must not mutate customer selectionSidebarOpen');

      await page.keyboard.press('Control+b');
      await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('collapsed'));
      sidebarOpen = await page.evaluate(async () => (await import('/js/store.js')).store.state.selectionSidebarOpen);
      assert.equal(sidebarOpen, true, 'Admin desktop Ctrl+B reopen must not mutate customer selectionSidebarOpen');

      // Admin Ctrl+Shift+C must NOT copy stale customer selectedMovies
      await page.keyboard.press('Control+Shift+C');
      await page.waitForTimeout(50);
      assert.equal(await page.evaluate(() => window.__copyCalls), 1, 'Admin Ctrl+Shift+C must not copy stale customer selections');

      // Mobile Admin Ctrl+B opens and closes mobile Admin Drawer without mutating selectionSidebarOpen
      await page.setViewportSize({ width: 375, height: 667 });
      await page.waitForTimeout(100);

      await page.keyboard.press('Control+b');
      await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('open'));
      sidebarOpen = await page.evaluate(async () => (await import('/js/store.js')).store.state.selectionSidebarOpen);
      assert.equal(sidebarOpen, true, 'Admin mobile Ctrl+B open must not mutate customer selectionSidebarOpen');

      await page.keyboard.press('Control+b');
      await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('open'));
      sidebarOpen = await page.evaluate(async () => (await import('/js/store.js')).store.state.selectionSidebarOpen);
      assert.equal(sidebarOpen, true, 'Admin mobile Ctrl+B close must not mutate customer selectionSidebarOpen');

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.waitForTimeout(100);
    } finally {
      await page.evaluate(async () => {
        const { store } = await import('/js/store.js');
        if (window.__origCopy) store.copySelectedIds = window.__origCopy;
      });
    }
  });

  it('P5-S5-5: Subscriber & Role Isolation — adminSelection updates do not recreate #loginBtn children; role/mediaMode/scanning updates still work', async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAsAdmin();

    // Capture exact DOM reference inside #loginBtn
    await page.evaluate(() => {
      window.__loginSpan = document.querySelector('#loginBtn span');
      window.__loginSvg = document.querySelector('#loginBtn svg');
    });

    // Trigger live adminSelection updates
    await page.evaluate(async (items) => {
      const { store } = await import('/js/store.js');
      store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: [items[0]] });
    }, s5Catalog);
    await page.waitForFunction(() => document.querySelector('#selectionBadge')?.textContent?.trim() === '1');

    await page.evaluate(async (items) => {
      const { store } = await import('/js/store.js');
      store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: [items[0], items[1]] });
    }, s5Catalog);
    await page.waitForFunction(() => document.querySelector('#selectionBadge')?.textContent?.trim() === '2');

    const loginPreserved = await page.evaluate(() => ({
      spanSame: document.querySelector('#loginBtn span') === window.__loginSpan,
      svgSame: document.querySelector('#loginBtn svg') === window.__loginSvg,
      badgeText: document.querySelector('#selectionBadge')?.textContent?.trim()
    }));
    assert.equal(loginPreserved.spanSame, true, 'adminSelection updates must not recreate #loginBtn <span>');
    assert.equal(loginPreserved.svgSame, true, 'adminSelection updates must not recreate #loginBtn <svg>');
    assert.equal(loginPreserved.badgeText, '2');

    // Verify mediaMode updates still update shell and Admin button label
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      await store.setMediaMode('games');
    });
    await page.waitForFunction(() => document.documentElement.getAttribute('data-gaming') === 'true');
    assert.equal(await page.evaluate(() => document.querySelector('#addMovieBtnLabel')?.textContent?.trim()), 'افزودن بازی');
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      await store.setMediaMode('movies');
    });
    await page.waitForFunction(() => document.documentElement.getAttribute('data-gaming') === 'false');
    assert.equal(await page.evaluate(() => document.querySelector('#addMovieBtnLabel')?.textContent?.trim()), 'افزودن فیلم');

    // Verify scanning updates still toggle #syncIndicator
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({ scanning: true });
    });
    await page.waitForFunction(() => !document.querySelector('#syncIndicator')?.classList.contains('hidden'));
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store._set({ scanning: false });
    });
    await page.waitForFunction(() => document.querySelector('#syncIndicator')?.classList.contains('hidden'));

    // Verify Admin -> Customer -> Admin role transitions update full shell cleanly
    await logoutToCustomer();
    const customerShell = await page.evaluate(() => ({
      loginText: document.querySelector('#loginBtn span')?.textContent?.trim(),
      adminHidden: document.querySelector('#adminPanel')?.classList.contains('hidden'),
      selHidden: document.querySelector('#selectionSidebar')?.classList.contains('hidden'),
      adminBtnHidden: document.querySelector('#adminPanelBtn')?.classList.contains('hidden'),
      custBtnHidden: document.querySelector('#customerSelectionBtn')?.classList.contains('hidden')
    }));
    assert.equal(customerShell.loginText, 'ورود مدیر');
    assert.equal(customerShell.adminHidden, true);
    assert.equal(customerShell.selHidden, false);
    assert.equal(customerShell.adminBtnHidden, true);
    assert.equal(customerShell.custBtnHidden, false);

    await loginAsAdmin();
    const adminShell = await page.evaluate(() => ({
      loginText: document.querySelector('#loginBtn span')?.textContent?.trim(),
      adminHidden: document.querySelector('#adminPanel')?.classList.contains('hidden'),
      selHidden: document.querySelector('#selectionSidebar')?.classList.contains('hidden'),
      adminBtnHidden: document.querySelector('#adminPanelBtn')?.classList.contains('hidden'),
      custBtnHidden: document.querySelector('#customerSelectionBtn')?.classList.contains('hidden')
    }));
    assert.equal(adminShell.loginText, 'خروج مدیر');
    assert.equal(adminShell.adminHidden, false);
    assert.equal(adminShell.selHidden, true);
    assert.equal(adminShell.adminBtnHidden, false);
    assert.equal(adminShell.custBtnHidden, true);
  });

  it('P5-S5-6: Admin Card & Resize Isolation — Admin cards never inherit customer .selected/aria-pressed; Admin resize preserves customer sidebar state & Step 4 drawer behavior', async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await logoutToCustomer();

    // Prepopulate customer selection and keep customer sidebar open
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.clearSelection();
      store.select('0001');
      store.select('0002');
      if (!store.state.selectionSidebarOpen) store.toggleSelectionSidebar();
    });
    await page.waitForFunction(() => document.querySelectorAll('movie-card.selected').length === 2);

    const customerCards = await page.evaluate(() => ({
      selectedCount: document.querySelectorAll('movie-card.selected').length,
      pressedTrue: document.querySelectorAll('movie-card[aria-pressed="true"]').length
    }));
    assert.equal(customerCards.selectedCount, 2, 'Customer cards must show .selected in customer mode');
    assert.equal(customerCards.pressedTrue, 2, 'Customer cards must show aria-pressed="true" in customer mode');

    // Log in as Admin -> Admin cards must not inherit .selected or aria-pressed="true"
    await loginAsAdmin();
    await page.waitForFunction(() => document.querySelectorAll('movie-card [data-action="edit"]').length >= 6);

    const adminCards = await page.evaluate(() => {
      const firstCard = document.querySelector('movie-card');
      // Also verify direct syncSelected(true) respects Admin role
      firstCard.syncSelected(true);
      return {
        selectedCount: document.querySelectorAll('movie-card.selected').length,
        pressedTrue: document.querySelectorAll('movie-card[aria-pressed="true"]').length,
        editButtons: document.querySelectorAll('movie-card [data-action="edit"]').length
      };
    });
    assert.equal(adminCards.selectedCount, 0, 'Admin cards must not inherit customer .selected class');
    assert.equal(adminCards.pressedTrue, 0, 'Admin cards must not inherit customer aria-pressed="true"');
    assert.ok(adminCards.editButtons >= 6, 'Admin edit buttons must remain intact');

    // Resize across 900px while logged in as Admin -> selectionSidebarOpen must remain untouched
    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForTimeout(100);
    await page.click('#adminPanelBtn');
    await page.waitForFunction(() => document.querySelector('#adminPanel').classList.contains('open'));
    await page.click('#closeAdminPanel');
    await page.waitForFunction(() => !document.querySelector('#adminPanel').classList.contains('open'));

    const sidebarAfterAdminResize = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      return store.state.selectionSidebarOpen;
    });
    assert.equal(sidebarAfterAdminResize, true, 'Admin viewport resize and mobile drawer open/close must not mutate customer selectionSidebarOpen');

    // Return to desktop -> Step 4 Admin Panel remains operational
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(100);
    const adminBackDesktop = await page.evaluate(() => ({
      hidden: document.querySelector('#adminPanel').classList.contains('hidden'),
      open: document.querySelector('#adminPanel').classList.contains('open'),
      overlayActive: document.querySelector('#overlay').classList.contains('active')
    }));
    assert.equal(adminBackDesktop.hidden, false);
    assert.equal(adminBackDesktop.open, false);
    assert.equal(adminBackDesktop.overlayActive, false);

    // Log out -> customer selection styling restores and customer narrow resize still closes selectionSidebarOpen
    await logoutToCustomer();
    await page.waitForFunction(() => document.querySelectorAll('movie-card.selected').length === 2);

    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForFunction(async () => !(await import('/js/store.js')).store.state.selectionSidebarOpen);
    const customerSidebarAfterResize = await page.evaluate(async () => (await import('/js/store.js')).store.state.selectionSidebarOpen);
    assert.equal(customerSidebarAfterResize, false, 'Customer-mode narrow resize must still collapse selectionSidebarOpen');
  });
});





