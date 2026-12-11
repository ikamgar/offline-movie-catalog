'use strict';
/**
 * Phase 5, Step 8 — Responsive Admin UI & CSS Polish (P5-S8-01 .. P5-S8-09).
 *
 * Verifies:
 * 1. Mobile/tablet Admin header zero overflow (header & document), zero overlap,
 *    unclipped #loginBtn & #mobileFilterBtn, and usable search (320–430px).
 * 2. Open mobile/tablet Admin drawer (<=900px) releases transform containing block so
 *    Order Detail & Change Password overlays cover the full viewport, and closed
 *    drawer hides fixed overlays.
 * 3. Diagnostics issue lists wrap long paths & unspaced strings cleanly (320px, 768px).
 * 4. Mobile Edit modal form row collapse + action wrapping + drawer touch targets.
 * 5. Touch context (hasTouch: true) shows .movie-card-edit-btn at 768x1024.
 * 6. All 4 theme combinations maintain >= 4.5:1 composited contrast and visible
 *    keyboard :focus-visible rings on Admin & modal controls.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

let chromium;
try { chromium = require('playwright').chromium; } catch {}
const { startUIStub } = require('../helpers/ui-stub');
const skipIfNoBrowser = () => chromium ? false : { skip: 'Playwright browsers not installed' };

const catalog = [
  { uid: '0001', id: '0001', title: 'Heat', year: 1995, genres: ['Action', 'Drama'], type: 'Movie', poster: '/api/poster/0001', imdbRating: 8.3, plotSummary: 'Crime drama.' },
  { uid: 'series:breaking bad', id: null, title: 'Breaking Bad', year: null, genres: ['Drama'], type: 'Series', poster: '/api/poster/missing', imdbRating: 9.5, plotSummary: null }
];

const diagnosticsReport = {
  timestamp: '2026-06-15T10:30:00.000Z',
  summary: { totalMovies: 120, totalFiles: 120, totalGenres: 6, totalGames: 2, typeCounts: { Movie: 100, Series: 20 }, totalIssues: 3 },
  issues: {
    duplicateIds: [{
      id: '0001',
      count: 2,
      paths: ['/mnt/media/VeryLongDirectoryNameForTestingOverflow/Movies/Action/0001_Heat_1995_BluRay_1080p_Extended.jpg']
    }],
    duplicateSeriesTitles: [],
    missingPosters: [{
      id: '0999',
      title: 'SuperLongMovieTitleWithoutSpacesToTestOverflowBehaviorInDiagnosticsModal2026'
    }],
    invalidFilenames: [{
      file: 'invalid_super_long_unspaced_filename_with_many_segments_2026_1080p_HEVC.mkv',
      reason: 'Invalid format'
    }],
    missingYears: [],
    unknownTypes: [],
    brokenLinks: [],
    emptyGenres: [],
    conflictingMetadata: [],
    orphanMetadata: []
  },
  storage: { warnings: [] }
};

const sampleOrders = [
  {
    id: 'ord-s8-1',
    number: 1,
    status: 'new',
    createdAt: '2026-06-15T10:30:00.000Z',
    createdBy: 'مدیر ارشد سیستم بسیار طولانی برای تست شکستن خط',
    customerName: 'علی رضایی',
    note: 'تست',
    movies: [catalog[0]]
  },
  {
    id: 'ord-s8-2',
    number: 2,
    status: 'preparing',
    createdAt: '2026-06-14T10:30:00.000Z',
    createdBy: 'admin',
    customerName: 'سارا',
    note: '',
    movies: [catalog[0]]
  },
  {
    id: 'ord-s8-3',
    number: 3,
    status: 'done',
    createdAt: '2026-06-13T10:30:00.000Z',
    createdBy: 'admin',
    customerName: 'رضا',
    note: '',
    movies: [catalog[1]]
  }
];

describe('Phase 5, Step 8 — responsive Admin UI & CSS polish', { skip: skipIfNoBrowser() }, () => {
  let browser, stub;

  async function openAdminPage(viewport = { width: 1280, height: 800 }, { orders = sampleOrders, isAdminConnected = true } = {}) {
    const p = await browser.newPage({ viewport });
    try {
      await p.goto(`http://localhost:${stub.port}/`);
      await p.waitForFunction(() => document.querySelectorAll('movie-card').length >= 2, null, { timeout: 10000 });

      await p.waitForSelector('#loginBtn', { state: 'visible', timeout: 5000 });
      await p.click('#loginBtn');
      await p.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
      await p.fill('#username', 'admin');
      await p.fill('#password', 'password123');
      await p.click('#submitBtn');

      await p.waitForSelector('#adminPanelBtn:not(.hidden)', { state: 'visible', timeout: 5000 });
      await p.waitForSelector('#adminPanel:not(.hidden)', { state: 'attached', timeout: 5000 });
      await p.waitForSelector('movie-card [data-action="edit"]', { state: 'attached', timeout: 5000 });

      if (orders !== null) {
        await p.evaluate(async ({ nextOrders, connected }) => {
          const { store } = await import('/js/store.js');
          store._set({ orders: nextOrders, isAdminConnected: connected });
        }, { nextOrders: orders, connected: isAdminConnected });
        if (orders.length > 0) {
          await p.waitForSelector('.order-card .order-view-btn', { state: 'attached', timeout: 5000 });
          await p.waitForSelector('.order-status-chip.new', { state: 'attached', timeout: 5000 });
          await p.waitForSelector('.order-status-chip.preparing', { state: 'attached', timeout: 5000 });
          await p.waitForSelector('.order-status-chip.done', { state: 'attached', timeout: 5000 });
        }
      }

      const expectedConnSelector = isAdminConnected
        ? '.admin-connection-status.connected'
        : '.admin-connection-status.disconnected';
      await p.waitForSelector(expectedConnSelector, { state: 'attached', timeout: 5000 });

      return p;
    } catch (err) {
      await p.close().catch(() => {});
      throw err;
    }
  }

  async function waitForHeaderLayoutSettled(page, vw, timeoutMs = 3000) {
    await page.waitForFunction((targetWidth) => {
      const h = document.querySelector('.app-header');
      return window.innerWidth === targetWidth && h && Math.round(h.getBoundingClientRect().height) === 92;
    }, vw, { timeout: timeoutMs });

    const settled = await page.evaluate(({ targetWidth, budgetMs }) => {
      return new Promise((resolve) => {
        const deadline = performance.now() + budgetMs;
        let lastSnapshot = null;
        let stableFrames = 0;
        let lastReason = 'uninitialized';

        const snap = () => {
          const header = document.querySelector('.app-header');
          if (!header) return { ok: false, reason: 'missing .app-header' };
          if (window.innerWidth !== targetWidth) {
            return { ok: false, reason: `innerWidth ${window.innerWidth} !== ${targetWidth}` };
          }
          if (Math.round(header.getBoundingClientRect().height) !== 92) {
            return { ok: false, reason: `header height ${Math.round(header.getBoundingClientRect().height)} !== 92` };
          }
          const activeTransitions = typeof header.getAnimations === 'function'
            ? header.getAnimations({ subtree: true }).filter((anim) => {
                if (anim.playState !== 'running') return false;
                const timing = anim.effect && typeof anim.effect.getComputedTiming === 'function'
                  ? anim.effect.getComputedTiming()
                  : null;
                return !timing || Number.isFinite(timing.iterations);
              })
            : [];
          if (activeTransitions.length > 0) {
            return {
              ok: false,
              reason: `active transitions (${activeTransitions.map((a) => a.transitionProperty || a.animationName || a.id || 'anim').join(', ')})`
            };
          }

          const hr = header.getBoundingClientRect();
          const controls = Array.from(header.querySelectorAll('button, input, a'))
            .filter((el) => {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden') return false;
              let p = el;
              while (p && p !== header) {
                if (getComputedStyle(p).display === 'none' || p.classList.contains('hidden')) return false;
                p = p.parentElement;
              }
              return true;
            })
            .map((el) => {
              const b = el.getBoundingClientRect();
              return [
                el.id || el.className.split(' ')[0],
                Math.round(b.left * 10) / 10,
                Math.round(b.top * 10) / 10,
                Math.round(b.right * 10) / 10,
                Math.round(b.bottom * 10) / 10,
                Math.round(b.width * 10) / 10,
                Math.round(b.height * 10) / 10
              ].join(':');
            })
            .join('|');

          const headerKey = [
            window.innerWidth,
            Math.round(hr.left * 10) / 10,
            Math.round(hr.top * 10) / 10,
            Math.round(hr.width * 10) / 10,
            Math.round(hr.height * 10) / 10,
            controls
          ].join('||');

          return { ok: true, key: headerKey };
        };

        const step = () => {
          const cur = snap();
          if (!cur.ok) {
            stableFrames = 0;
            lastSnapshot = null;
            lastReason = cur.reason;
          } else if (cur.key === lastSnapshot) {
            stableFrames += 1;
            if (stableFrames >= 3) {
              resolve({ settled: true, frames: stableFrames });
              return;
            }
          } else {
            lastReason = lastSnapshot ? 'geometry changed between frames' : 'initial stable frame';
            lastSnapshot = cur.key;
            stableFrames = 1;
          }

          if (performance.now() >= deadline) {
            resolve({ settled: false, reason: lastReason, lastSnapshot });
            return;
          }
          requestAnimationFrame(step);
        };

        requestAnimationFrame(step);
      });
    }, { targetWidth: vw, budgetMs: timeoutMs });

    assert.equal(
      settled.settled,
      true,
      `width=${vw}: header layout did not stabilize within ${timeoutMs}ms (${settled.reason})`
    );
  }

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(catalog, { diagnostics: diagnosticsReport });
  });

  after(async () => {
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P5-S8-02: prevents Admin header overflow/overlap and keeps usable search across 320–430px', async () => {
    const page = await openAdminPage({ width: 1280, height: 800 });
    try {
      for (const width of [320, 375, 390, 430]) {
        const height = width === 320 ? 568 : 800;
        await page.setViewportSize({ width, height });
        await waitForHeaderLayoutSettled(page, width);

        const headerReport = await page.evaluate((vw) => {
          const header = document.querySelector('.app-header');
          const loginBtn = document.getElementById('loginBtn');
          const mobileFilterBtn = document.getElementById('mobileFilterBtn');
          const search = document.querySelector('.search-input');

          if (!header) return { missing: '.app-header' };
          if (!loginBtn) return { missing: '#loginBtn' };
          if (!mobileFilterBtn) return { missing: '#mobileFilterBtn' };
          if (!search) return { missing: '.search-input' };

          const hr = header.getBoundingClientRect();
          const isShown = (el) => {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            let p = el;
            while (p && p !== header) {
              if (getComputedStyle(p).display === 'none' || p.classList.contains('hidden')) return false;
              p = p.parentElement;
            }
            return true;
          };

          const items = Array.from(header.querySelectorAll('button, input, a'))
            .filter(isShown)
            .map((el) => {
              const b = el.getBoundingClientRect();
              return {
                id: el.id || el.className.split(' ')[0],
                left: Math.round(b.left),
                right: Math.round(b.right),
                top: Math.round(b.top),
                bottom: Math.round(b.bottom),
                clipped: b.left < -1 || b.right > vw + 1 || b.top < hr.top - 2 || b.bottom > hr.bottom + 2
              };
            });

          const overlaps = [];
          for (let i = 0; i < items.length; i++) {
            for (let j = i + 1; j < items.length; j++) {
              const a = items[i];
              const b = items[j];
              const xOv = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const yOv = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (xOv > 1 && yOv > 1) overlaps.push(`${a.id}<->${b.id}`);
            }
          }

          const loginRect = loginBtn.getBoundingClientRect();
          const filterRect = mobileFilterBtn.getBoundingClientRect();
          const searchRect = search.getBoundingClientRect();
          const filterSearchXOv = Math.min(filterRect.right, searchRect.right) - Math.max(filterRect.left, searchRect.left);
          const filterSearchYOv = Math.min(filterRect.bottom, searchRect.bottom) - Math.max(filterRect.top, searchRect.top);

          return {
            missing: null,
            headerHeight: Math.round(hr.height),
            headerOverflow: header.scrollWidth > header.clientWidth + 1,
            docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
            loginVisible: isShown(loginBtn) && loginRect.width > 0 && loginRect.height > 0,
            loginInViewport: loginRect.left >= -1 && loginRect.right <= vw + 1,
            filterVisible: isShown(mobileFilterBtn) && filterRect.width > 0 && filterRect.height > 0,
            filterSearchOverlap: filterSearchXOv > 1 && filterSearchYOv > 1,
            clipped: items.filter((i) => i.clipped),
            overlaps,
            searchWidth: Math.round(searchRect.width)
          };
        }, width);

        assert.equal(headerReport.missing, null, `width=${width}: missing required header element ${headerReport.missing}`);
        assert.equal(headerReport.headerHeight, 92, `width=${width}: expected 2-row Admin header height 92px`);
        assert.equal(headerReport.headerOverflow, false, `width=${width}: header horizontal overflow`);
        assert.equal(headerReport.docOverflow, false, `width=${width}: document horizontal overflow`);
        assert.equal(headerReport.loginVisible, true, `width=${width}: #loginBtn must be visible`);
        assert.equal(headerReport.loginInViewport, true, `width=${width}: #loginBtn must sit inside [0, ${width}]`);
        assert.equal(headerReport.filterVisible, true, `width=${width}: #mobileFilterBtn must be visible`);
        assert.equal(headerReport.filterSearchOverlap, false, `width=${width}: #mobileFilterBtn overlaps .search-input`);
        assert.deepEqual(headerReport.clipped, [], `width=${width}: clipped header controls`);
        assert.deepEqual(headerReport.overlaps, [], `width=${width}: overlapping header controls`);
        assert.ok(headerReport.searchWidth >= 200, `width=${width}: search bar width ${headerReport.searchWidth} < 200`);
      }
    } finally {
      await page.close().catch(() => {});
    }
  });

  it('P5-S8-01 / P5-S8-08: Order Detail and Change Password overlays cover full viewport from open mobile/tablet drawer', async () => {
    const page = await openAdminPage({ width: 375, height: 667 });
    try {
      for (const vp of [{ width: 375, height: 667 }, { width: 768, height: 1024 }]) {
        await page.setViewportSize(vp);
        await page.waitForFunction((vw) => window.innerWidth === vw, vp.width, { timeout: 5000 });

        const isOpen = await page.evaluate(() => document.getElementById('adminPanel')?.classList.contains('open'));
        if (!isOpen) {
          await page.waitForSelector('#adminPanelBtn:not(.hidden)', { state: 'visible', timeout: 5000 });
          await page.click('#adminPanelBtn');
        }
        await page.waitForSelector('admin-panel.open', { state: 'visible', timeout: 5000 });
        await page.waitForFunction(() => getComputedStyle(document.getElementById('adminPanel')).transform === 'none', null, { timeout: 5000 });

        await page.waitForSelector('.order-view-btn', { state: 'visible', timeout: 5000 });
        await page.click('.order-view-btn');
        await page.waitForSelector('#orderDetailOverlay.active .order-detail', { state: 'visible', timeout: 5000 });
        const od = await page.evaluate(() => {
          const ovEl = document.getElementById('orderDetailOverlay');
          const dlgEl = document.querySelector('.order-detail');
          const actionsEl = document.querySelector('.order-detail-actions');
          if (!ovEl || !dlgEl || !actionsEl) {
            return { missing: !ovEl ? '#orderDetailOverlay' : !dlgEl ? '.order-detail' : '.order-detail-actions' };
          }
          const ov = ovEl.getBoundingClientRect();
          const dlg = dlgEl.getBoundingClientRect();
          return {
            missing: null,
            ov: { x: Math.round(ov.x), y: Math.round(ov.y), w: Math.round(ov.width), h: Math.round(ov.height) },
            dlgInViewport: dlg.left >= 0 && dlg.right <= window.innerWidth + 1 && dlg.width > 330,
            actionsOverflow: actionsEl.scrollWidth > actionsEl.clientWidth + 1,
            vw: window.innerWidth,
            vh: window.innerHeight
          };
        });
        assert.equal(od.missing, null, `missing element ${od.missing}`);
        assert.deepEqual(od.ov, { x: 0, y: 0, w: od.vw, h: od.vh });
        assert.equal(od.dlgInViewport, true);
        assert.equal(od.actionsOverflow, false);

        await page.click('#orderDetailClose');
        await page.waitForFunction(() => !document.getElementById('orderDetailOverlay')?.classList.contains('active'), null, { timeout: 5000 });

        await page.waitForSelector('#changePasswordBtn', { state: 'visible', timeout: 5000 });
        await page.click('#changePasswordBtn');
        await page.waitForSelector('#changePasswordOverlay', { state: 'visible', timeout: 5000 });
        const pw = await page.evaluate(() => {
          const ovEl = document.getElementById('changePasswordOverlay');
          const dlgEl = document.querySelector('.change-password-dialog');
          if (!ovEl || !dlgEl) return { missing: !ovEl ? '#changePasswordOverlay' : '.change-password-dialog' };
          const ov = ovEl.getBoundingClientRect();
          const dlg = dlgEl.getBoundingClientRect();
          return {
            missing: null,
            ov: { x: Math.round(ov.x), y: Math.round(ov.y), w: Math.round(ov.width), h: Math.round(ov.height) },
            dlgInViewport: dlg.left >= 0 && dlg.right <= window.innerWidth + 1,
            vw: window.innerWidth,
            vh: window.innerHeight
          };
        });
        assert.equal(pw.missing, null, `missing element ${pw.missing}`);
        assert.deepEqual(pw.ov, { x: 0, y: 0, w: pw.vw, h: pw.vh });
        assert.equal(pw.dlgInViewport, true);

        await page.click('#changePasswordCancel');
        await page.waitForFunction(() => document.getElementById('changePasswordOverlay')?.style.display === 'none', null, { timeout: 5000 });

        await page.click('.admin-panel-close');
        await page.waitForFunction(() => !document.getElementById('adminPanel')?.classList.contains('open'), null, { timeout: 5000 });
        const closedOverlays = await page.evaluate(() => ({
          odVis: getComputedStyle(document.getElementById('orderDetailOverlay')).visibility,
          odPe: getComputedStyle(document.getElementById('orderDetailOverlay')).pointerEvents,
          pwVis: getComputedStyle(document.getElementById('changePasswordOverlay')).visibility,
          pwPe: getComputedStyle(document.getElementById('changePasswordOverlay')).pointerEvents
        }));
        assert.equal(closedOverlays.odVis, 'hidden');
        assert.equal(closedOverlays.odPe, 'none');
        assert.equal(closedOverlays.pwVis, 'hidden');
        assert.equal(closedOverlays.pwPe, 'none');
      }
    } finally {
      await page.close().catch(() => {});
    }
  });

  it('P5-S8-06 / P5-S8-07: Diagnostics issue lists, Edit modal, and mobile drawer touch targets fit cleanly', async () => {
    const page = await openAdminPage({ width: 320, height: 568 });
    try {
      for (const vp of [{ width: 320, height: 568 }, { width: 768, height: 1024 }]) {
        await page.setViewportSize(vp);
        await page.waitForFunction((vw) => window.innerWidth === vw, vp.width, { timeout: 5000 });
        await page.waitForSelector('#diagnosticsBtn:not(.hidden)', { state: 'visible', timeout: 5000 });
        await page.click('#diagnosticsBtn');
        await page.waitForSelector('diagnostics-modal .diag-issue-item', { state: 'visible', timeout: 5000 });
        const diag = await page.evaluate(() => {
          const dlg = document.getElementById('diagModal');
          const body = dlg ? dlg.querySelector('.diag-modal-body') : null;
          const lists = dlg ? Array.from(dlg.querySelectorAll('.diag-issue-list')) : [];
          if (!dlg || !body || !lists.length) return { missing: !dlg ? '#diagModal' : !body ? '.diag-modal-body' : '.diag-issue-list' };
          return {
            missing: null,
            dlgOverflow: dlg.scrollWidth > dlg.clientWidth + 1,
            bodyOverflow: body.scrollWidth > body.clientWidth + 1,
            listOverflow: lists.some((l) => l.scrollWidth > l.clientWidth + 1)
          };
        });
        assert.equal(diag.missing, null, `missing diagnostics element ${diag.missing}`);
        assert.equal(diag.dlgOverflow, false);
        assert.equal(diag.bodyOverflow, false);
        assert.equal(diag.listOverflow, false);
        await page.click('#closeDiag');
        await page.waitForFunction(() => document.querySelector('diagnostics-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
      }

      await page.setViewportSize({ width: 320, height: 568 });
      await page.waitForFunction(() => window.innerWidth === 320, null, { timeout: 5000 });
      await page.waitForSelector('movie-card [data-action="edit"]', { state: 'attached', timeout: 5000 });
      await page.evaluate(() => {
        const btn = document.querySelector('movie-card [data-action="edit"]');
        if (!btn) throw new Error('Expected movie-card [data-action="edit"] to exist');
        btn.click();
      });
      await page.waitForSelector('edit-modal:not(.hidden) #editForm', { state: 'visible', timeout: 5000 });
      const edit = await page.evaluate(() => {
        const dlg = document.querySelector('edit-modal .edit-modal');
        const row = document.querySelector('edit-modal .edit-form-row');
        const actions = document.querySelector('edit-modal .edit-form-actions');
        if (!dlg || !row || !actions) return { missing: !dlg ? '.edit-modal' : !row ? '.edit-form-row' : '.edit-form-actions' };
        return {
          missing: null,
          dlgOverflow: dlg.scrollWidth > dlg.clientWidth + 1,
          colCount: getComputedStyle(row).gridTemplateColumns.trim().split(/\s+/).length,
          actionsOverflow: actions.scrollWidth > actions.clientWidth + 1,
          actionsWrap: getComputedStyle(actions).flexWrap
        };
      });
      assert.equal(edit.missing, null, `missing edit modal element ${edit.missing}`);
      assert.equal(edit.dlgOverflow, false);
      assert.equal(edit.colCount, 1);
      assert.equal(edit.actionsOverflow, false);
      assert.equal(edit.actionsWrap, 'wrap');
      await page.click('#editCancelBtn');
      await page.waitForFunction(() => document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });

      await page.setViewportSize({ width: 375, height: 667 });
      await page.waitForFunction(() => window.innerWidth === 375, null, { timeout: 5000 });
      await page.click('#adminPanelBtn');
      await page.waitForSelector('admin-panel.open', { state: 'visible', timeout: 5000 });
      await page.waitForFunction(() => getComputedStyle(document.getElementById('adminPanel')).transform === 'none', null, { timeout: 5000 });

      const targets = await page.evaluate(() => {
        const closeBtn = document.querySelector('.admin-panel-close');
        const saveBtn = document.getElementById('saveOrderBtn');
        const clearBtn = document.getElementById('clearBtn');
        const statusFilter = document.getElementById('orderStatusFilter');
        const dateFilter = document.getElementById('orderDateFilter');
        const cardBtn = document.querySelector('.order-card-actions .btn');
        const required = [
          ['.admin-panel-close', closeBtn],
          ['#saveOrderBtn', saveBtn],
          ['#clearBtn', clearBtn],
          ['#orderStatusFilter', statusFilter],
          ['#orderDateFilter', dateFilter],
          ['.order-card-actions .btn', cardBtn]
        ];
        const missing = required.filter(([, el]) => !el).map(([name]) => name);
        if (missing.length) return { missing };
        return {
          missing: [],
          closeH: Math.round(closeBtn.getBoundingClientRect().height),
          closeW: Math.round(closeBtn.getBoundingClientRect().width),
          saveH: Math.round(saveBtn.getBoundingClientRect().height),
          clearH: Math.round(clearBtn.getBoundingClientRect().height),
          stacked: saveBtn.getBoundingClientRect().top < clearBtn.getBoundingClientRect().top,
          statusH: Math.round(statusFilter.getBoundingClientRect().height),
          dateH: Math.round(dateFilter.getBoundingClientRect().height),
          cardBtnH: Math.round(cardBtn.getBoundingClientRect().height)
        };
      });
      assert.deepEqual(targets.missing, [], `missing drawer touch targets: ${targets.missing.join(', ')}`);
      assert.ok(targets.closeW >= 38 && targets.closeH >= 38, `close button ${targets.closeW}x${targets.closeH} < 38`);
      assert.equal(targets.stacked, true, 'expected mobile action buttons to stack vertically');
      assert.ok(targets.saveH >= 40 && targets.clearH >= 40, `stacked action height ${targets.saveH}/${targets.clearH} < 40`);
      assert.ok(targets.statusH >= 38 && targets.dateH >= 38, `filter control height ${targets.statusH}/${targets.dateH} < 38`);
      assert.ok(targets.cardBtnH >= 36, `order card action height ${targets.cardBtnH} < 36`);
    } finally {
      await page.close().catch(() => {});
    }
  });

  it('P5-S8-04: coarse-pointer touch tablet context exposes .movie-card-edit-btn at 768x1024', async () => {
    const touchCtx = await browser.newContext({ hasTouch: true, viewport: { width: 768, height: 1024 } });
    try {
      const touchPage = await touchCtx.newPage();
      await touchPage.goto(`http://localhost:${stub.port}/`);
      await touchPage.waitForFunction(() => document.querySelectorAll('movie-card').length >= 2, null, { timeout: 10000 });
      await touchPage.click('#loginBtn');
      await touchPage.waitForSelector('login-modal.open #username', { state: 'visible', timeout: 5000 });
      await touchPage.fill('#username', 'admin');
      await touchPage.fill('#password', 'password123');
      await touchPage.click('#submitBtn');
      await touchPage.waitForSelector('movie-card [data-action="edit"]', { state: 'attached', timeout: 5000 });
      const touchState = await touchPage.evaluate(() => {
        const btn = document.querySelector('movie-card [data-action="edit"]');
        return {
          coarse: matchMedia('(hover: none) and (pointer: coarse)').matches,
          opacity: getComputedStyle(btn).opacity
        };
      });
      assert.equal(touchState.coarse, true);
      assert.equal(touchState.opacity, '1');
    } finally {
      await touchCtx.close();
    }
  });

  it('P5-S8-03 / P5-S8-05: preserves >= 4.5:1 composited contrast and keyboard :focus-visible rings across all 4 themes', async () => {
    const page = await openAdminPage({ width: 1280, height: 800 });
    try {
      await page.evaluate(() => document.getElementById('adminPanel')?.classList.remove('collapsed'));
      await page.waitForSelector('#adminPanel:not(.hidden):not(.collapsed)', { state: 'visible', timeout: 5000 });
      await page.waitForSelector('#orderStatusFilter', { state: 'visible', timeout: 5000 });
      await page.waitForSelector('#orderDateFilter', { state: 'visible', timeout: 5000 });

      const measureTheme = async (theme, gaming) => {
        await page.evaluate(([t, g]) => {
          document.documentElement.setAttribute('data-theme', t);
          document.documentElement.setAttribute('data-gaming', g);
        }, [theme, gaming]);

        await page.evaluate(async () => {
          const { store } = await import('/js/store.js');
          store._set({ isAdminConnected: true });
        });
        await page.waitForSelector('.admin-connection-status.connected', { state: 'visible', timeout: 5000 });

        const metrics = await page.evaluate(() => {
          const required = {
            connConnected: document.querySelector('.admin-connection-status.connected'),
            chipNew: document.querySelector('.order-status-chip.new'),
            chipPrep: document.querySelector('.order-status-chip.preparing'),
            chipDone: document.querySelector('.order-status-chip.done'),
            statusFilter: document.getElementById('orderStatusFilter'),
            dateFilter: document.getElementById('orderDateFilter')
          };
          const missing = Object.entries(required).filter(([, el]) => !el).map(([k]) => k);
          if (missing.length) return { missing };

          const parse = (str) => {
            const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            return m ? [+m[1], +m[2], +m[3], m[4] !== undefined ? +m[4] : 1] : [0, 0, 0, 1];
          };
          const blend = (fg, bg) => {
            const a = fg[3];
            return [Math.round(fg[0] * a + bg[0] * (1 - a)), Math.round(fg[1] * a + bg[1] * (1 - a)), Math.round(fg[2] * a + bg[2] * (1 - a)), 1];
          };
          const bgOf = (el) => {
            const chain = [];
            for (let c = el; c && c.nodeType === 1; c = c.parentElement) {
              const cs = getComputedStyle(c);
              const col = parse(cs.backgroundColor);
              if (col[3] > 0) chain.unshift({ col, img: cs.backgroundImage });
            }
            let acc = [0, 0, 0, 1];
            for (const item of chain) {
              acc = blend(item.col, acc);
              if (item.img && item.img !== 'none') {
                const m = item.img.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
                if (m) acc = blend([+m[1], +m[2], +m[3], m[4] !== undefined ? +m[4] : 1], acc);
              }
            }
            return acc;
          };
          const lum = ([r, g, b]) => {
            const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const ratio = (el) => {
            const fg = parse(getComputedStyle(el).color);
            const bg = bgOf(el);
            const l1 = lum(fg[3] < 1 ? blend(fg, bg) : fg);
            const l2 = lum(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          };

          return {
            missing: [],
            ratios: {
              connConnected: ratio(required.connConnected),
              chipNew: ratio(required.chipNew),
              chipPrep: ratio(required.chipPrep),
              chipDone: ratio(required.chipDone)
            }
          };
        });

        assert.deepEqual(metrics.missing, [], `${theme}+gaming=${gaming}: missing expected Admin elements (${metrics.missing.join(', ')})`);

        await page.evaluate(async () => {
          const { store } = await import('/js/store.js');
          store._set({ isAdminConnected: false });
        });
        await page.waitForSelector('.admin-connection-status.disconnected', { state: 'visible', timeout: 5000 });
        const disconnRatio = await page.evaluate(() => {
          const el = document.querySelector('.admin-connection-status.disconnected');
          if (!el) return null;
          const parse = (str) => {
            const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            return m ? [+m[1], +m[2], +m[3], m[4] !== undefined ? +m[4] : 1] : [0, 0, 0, 1];
          };
          const blend = (fg, bg) => {
            const a = fg[3];
            return [Math.round(fg[0] * a + bg[0] * (1 - a)), Math.round(fg[1] * a + bg[1] * (1 - a)), Math.round(fg[2] * a + bg[2] * (1 - a)), 1];
          };
          const chain = [];
          for (let c = el; c && c.nodeType === 1; c = c.parentElement) {
            const cs = getComputedStyle(c);
            const col = parse(cs.backgroundColor);
            if (col[3] > 0) chain.unshift({ col, img: cs.backgroundImage });
          }
          let bg = [0, 0, 0, 1];
          for (const item of chain) {
            bg = blend(item.col, bg);
            if (item.img && item.img !== 'none') {
              const m = item.img.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
              if (m) bg = blend([+m[1], +m[2], +m[3], m[4] !== undefined ? +m[4] : 1], bg);
            }
          }
          const lum = ([r, g, b]) => {
            const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const fg = parse(getComputedStyle(el).color);
          const l1 = lum(fg[3] < 1 ? blend(fg, bg) : fg);
          const l2 = lum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        });
        assert.ok(disconnRatio !== null, `${theme}+gaming=${gaming}: missing .admin-connection-status.disconnected`);

        const allRatios = { ...metrics.ratios, connDisconnected: disconnRatio };
        for (const [k, v] of Object.entries(allRatios)) {
          assert.ok(v >= 4.5, `${theme}+gaming=${gaming} ${k} contrast ${v.toFixed(2)} < 4.5`);
        }
      };

      for (const [theme, gaming] of [['dark', 'false'], ['light', 'false'], ['dark', 'true'], ['light', 'true']]) {
        await measureTheme(theme, gaming);

        await page.focus('#orderStatusFilter');
        await page.keyboard.press('Tab');
        const focusState = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el) return { missing: true };
          const cs = getComputedStyle(el);
          return {
            missing: false,
            id: el.id,
            fv: el.matches(':focus-visible'),
            style: cs.outlineStyle,
            width: parseFloat(cs.outlineWidth)
          };
        });
        assert.equal(focusState.missing, false, `${theme}+gaming=${gaming}: expected activeElement after Tab`);
        assert.equal(focusState.id, 'orderDateFilter');
        assert.equal(focusState.fv, true);
        assert.notEqual(focusState.style, 'none');
        assert.ok(focusState.width >= 2);
      }
    } finally {
      await page.close().catch(() => {});
    }
  });
});
