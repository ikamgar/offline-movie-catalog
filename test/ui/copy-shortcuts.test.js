'use strict';
/**
 * P5c — D4 / FE-06 (copy, print and the order snapshot must use the shared
 * id-vs-title helper; Games never print "undefined") + D5 / FE-15 (Ctrl+B
 * toggles the selection panel exactly as the shortcuts modal advertises).
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

let chromium;
try { chromium = require('playwright').chromium; } catch {}
const { startUIStub } = require('../helpers/ui-stub');
const skipIfNoBrowser = () => chromium ? false : { skip: 'Playwright browsers not installed' };

const movies = [
  { uid: '0001', id: '0001', title: 'Heat', year: 1995, genres: ['Action'], type: 'Movie', poster: '/api/poster/0001', imdbRating: null, plotSummary: null },
  { uid: 'series:greys', id: null, title: "Grey's Anatomy", year: null, genres: [], type: 'Series', poster: '/api/poster/missing', imdbRating: null, plotSummary: null }
];
const games = [
  { uid: 'game:ghost rider', title: 'Ghost Rider', platforms: ['PS4', 'PS5'], type: 'Game', poster: '/api/game-poster/ghost%20rider' }
];

/** select one Movie, one Series and one Game through the real store */
async function selectAll(page) {
  await page.evaluate(async () => {
    const { store } = await import('/js/store.js');
    store.clearSelection();
    store.select('0001');
    store.select('series:greys');
    // games are lazily fetched on first entry into games mode (store.js boot logic)
    if (!store.state.games.length) await store.setMediaMode('games');
    store.select('game:ghost rider');
    if (store.state.mediaMode === 'games') await store.setMediaMode('movies');
  });
}

/** poll the real clipboard until the copy shortcut has written something */
async function readClipboard(page) {
  await page.waitForFunction(async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) { window.__clip = t; return true; }
    } catch { /* not yet */ }
    return false;
  }, null, { timeout: 4000 }).catch(() => {});
  return await page.evaluate(() => window.__clip || '');
}

// ─── D4 / FE-06 — copy, print, order snapshot ────────────────────────────────

describe('D4 / FE-06 — copy, print and order snapshot use the id-vs-title helper', { skip: skipIfNoBrowser() }, () => {
  let browser, context, stub, page;

  before(async () => {
    browser = await chromium.launch();
    context = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write']
    });
    stub = await startUIStub(movies, { games });
    page = await context.newPage();
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 2);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('FE-06: Ctrl+Shift+C copies id for Movies, title for Series and Games — no "undefined"', async () => {
    await selectAll(page);
    await page.keyboard.press('Control+Shift+C');
    const text = await readClipboard(page);
    const lines = text.split('\n').map((s) => s.trim()).filter(Boolean).sort();
    assert.ok(text.length > 0, 'clipboard must receive the list');
    assert.equal(/undefined/.test(text), false, `must not contain "undefined": ${JSON.stringify(text)}`);
    assert.deepEqual(lines, ['0001', 'Ghost Rider', "Grey's Anatomy"].sort(),
      `copied lines: ${JSON.stringify(lines)}`);
  });

  it('FE-06: print view is RTL and lists every ref exactly once, never "undefined"', async () => {
    await selectAll(page);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(() => import('/js/store.js').then((m) => m.store.printSelectedIds()))
    ]);
    await popup.waitForSelector('pre', { timeout: 4000 });
    const pre = await popup.textContent('pre');
    const dir = await popup.getAttribute('html', 'dir');
    const lang = await popup.getAttribute('html', 'lang');
    assert.equal(dir, 'rtl', 'print document must be RTL');
    assert.equal(lang, 'fa', 'print document must be lang=fa');
    assert.equal(/undefined/.test(pre), false, `print must not contain "undefined": ${JSON.stringify(pre)}`);
    const lines = pre.split('\n').map((s) => s.trim()).filter(Boolean);
    assert.equal(lines.length, 3, `three lines, got: ${JSON.stringify(lines)}`);
    assert.ok(lines.includes('0001 - Heat'), `movie line, got: ${JSON.stringify(lines)}`);
    assert.equal(lines.filter((l) => l === "Grey's Anatomy").length, 1,
      'series line must be the title exactly once');
    assert.equal(lines.filter((l) => l === 'Ghost Rider').length, 1,
      'game line must be the title exactly once');
    assert.equal((await popup.textContent('h1')).trim(), 'موارد انتخاب شده (3)',
      'mixed movie+game selection must use neutral header');
    assert.equal(await popup.title(), 'موارد انتخاب شده (3)',
      'mixed movie+game selection must use neutral document title');
    await popup.close().catch(() => {});
  });

  it('printSelectedIds: uses games header/title in games mode and movies header/title in movie mode', async () => {
    // 1. Games-only selection -> بازی‌های انتخاب شده (1)
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.clearSelection();
      if (!store.state.games.length) await store.setMediaMode('games');
      else await store.setMediaMode('games');
      store.select('game:ghost rider');
    });
    const [gamesPopup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(() => import('/js/store.js').then((m) => m.store.printSelectedIds()))
    ]);
    await gamesPopup.waitForSelector('h1', { timeout: 4000 });
    assert.equal((await gamesPopup.textContent('h1')).trim(), 'بازی‌های انتخاب شده (1)');
    assert.equal(await gamesPopup.title(), 'بازی‌های انتخاب شده (1)');
    await gamesPopup.close().catch(() => {});

    // 2. Movies-only selection -> فیلم‌های انتخاب شده (2)
    await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      store.clearSelection();
      await store.setMediaMode('movies');
      store.select('0001');
      store.select('series:greys');
    });
    const [moviesPopup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(() => import('/js/store.js').then((m) => m.store.printSelectedIds()))
    ]);
    await moviesPopup.waitForSelector('h1', { timeout: 4000 });
    assert.equal((await moviesPopup.textContent('h1')).trim(), 'فیلم‌های انتخاب شده (2)');
    assert.equal(await moviesPopup.title(), 'فیلم‌های انتخاب شده (2)');
    await moviesPopup.close().catch(() => {});
  });

  it('FE-06: the order snapshot (order detail) shows ids for Movies and titles for Series/Games', async () => {
    const orderMovies = [...movies, ...games];
    await page.evaluate((ms) => {
      return import('/js/store.js').then((m) => m.store.viewOrder({
        id: 'order-test-1', number: 7, createdAt: new Date().toISOString(),
        createdBy: 'admin', movies: ms
      }));
    }, orderMovies);
    // state: attached — the order card lives inside the (hidden) admin panel
    await page.waitForSelector('#orderDetailMovies .order-detail-movie', { state: 'attached', timeout: 4000 });
    const snap = await page.textContent('#orderDetailMovies');
    assert.equal(/undefined/.test(snap), false, `snapshot must not contain "undefined": ${JSON.stringify(snap)}`);
    assert.ok(snap.includes('Heat') && snap.includes('#0001'), `movie ref in snapshot: ${snap}`);
    assert.ok(snap.includes("Grey's Anatomy"), `series title in snapshot: ${snap}`);
    assert.ok(snap.includes('Ghost Rider'), `game title in snapshot: ${snap}`);
    const badges = await page.$$eval('#orderDetailMovies .order-detail-movie-id',
      (els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(badges, ['#0001'], `only the Movie carries an id badge: ${JSON.stringify(badges)}`);
    await page.evaluate(() => import('/js/store.js').then((m) => m.store.clearSelectedOrder()));
  });
});

// ─── D5 / FE-15 — Ctrl+B + shortcuts-modal parity ───────────────────────────

describe('D5 / FE-15 — Ctrl+B and shortcuts modal parity', { skip: skipIfNoBrowser() }, () => {
  let browser, context, stub, page;

  before(async () => {
    browser = await chromium.launch();
    context = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write']
    });
    stub = await startUIStub(movies, { games });
    page = await context.newPage();
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 2);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  const collapsed = () => page.evaluate(
    () => document.querySelector('#selectionSidebar').classList.contains('collapsed'));

  it('FE-15: Ctrl+B toggles the selection panel (open → collapsed → open)', async () => {
    assert.equal(await collapsed(), false, 'panel starts open');
    await page.keyboard.press('Control+b');
    await page.waitForFunction(
      () => document.querySelector('#selectionSidebar').classList.contains('collapsed'),
      null, { timeout: 2000 });
    assert.equal(await collapsed(), true, 'Ctrl+B must collapse the panel');
    await page.keyboard.press('Control+b');
    await page.waitForFunction(
      () => !document.querySelector('#selectionSidebar').classList.contains('collapsed'),
      null, { timeout: 2000 });
    assert.equal(await collapsed(), false, 'second Ctrl+B must reopen the panel');
  });

  it('FE-15: every shortcut advertised in the shortcuts modal actually works', async () => {
    // 1. "?" opens the modal and it advertises exactly the 6 known rows (incl. Ctrl+B)
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('?');
    await page.waitForSelector('shortcuts-modal:not(.hidden) [role="dialog"]', { timeout: 3000 });
    const rows = await page.$$eval('shortcuts-modal .shortcut-row',
      (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    assert.equal(rows.length, 6, `advertised rows: ${JSON.stringify(rows)}`);
    assert.ok(rows.some((r) => /CtrlB/.test(r) && r.includes('پنل انتخاب')),
      `Ctrl+B row must be advertised: ${JSON.stringify(rows)}`);
    assert.ok(rows.some((r) => /جستجو \/$/.test(r)),
      `slash row: ${JSON.stringify(rows)}`);
    assert.ok(rows.some((r) => r.includes('Esc')), `Esc row: ${JSON.stringify(rows)}`);
    assert.ok(rows.some((r) => /CtrlShiftD/.test(r)), `theme row: ${JSON.stringify(rows)}`);
    assert.ok(rows.some((r) => /CtrlShiftC/.test(r)), `copy row: ${JSON.stringify(rows)}`);
    assert.ok(rows.some((r) => r.includes('?')), `question-mark row: ${JSON.stringify(rows)}`);

    // Esc closes it (advertised "پاک کردن جستجو" is tested next; modal close first)
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('shortcuts-modal').classList.contains('hidden'),
      null, { timeout: 2000 });

    // 2. "/" focuses the search box
    await page.keyboard.press('/');
    await page.waitForFunction(
      () => document.activeElement && document.activeElement.classList.contains('search-input'),
      null, { timeout: 2000 });

    // 3. Esc clears + leaves the search box
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => {
      const i = document.querySelector('.search-input');
      return i && i.value === '' && document.activeElement !== i;
    }, null, { timeout: 2000 });

    // 4. Ctrl+Shift+D toggles the theme
    const themeBefore = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await page.keyboard.press('Control+Shift+D');
    await page.waitForFunction(
      (prev) => document.documentElement.getAttribute('data-theme') !== prev, themeBefore, { timeout: 2000 });
    await page.keyboard.press('Control+Shift+D');
    await page.waitForFunction(
      (prev) => document.documentElement.getAttribute('data-theme') === prev, themeBefore, { timeout: 2000 });

    // 5. Ctrl+B toggles the panel (same handler as the dedicated test)
    await page.keyboard.press('Control+b');
    await page.waitForFunction(
      () => document.querySelector('#selectionSidebar').classList.contains('collapsed'),
      null, { timeout: 2000 });
    await page.keyboard.press('Control+b');
    await page.waitForFunction(
      () => !document.querySelector('#selectionSidebar').classList.contains('collapsed'),
      null, { timeout: 2000 });

    // 6. Ctrl+Shift+C copies the selection (full FE-06 coverage lives above)
    await selectAll(page);
    await page.keyboard.press('Control+Shift+C');
    const clip = await readClipboard(page);
    assert.ok(clip.includes('0001') && clip.includes('Ghost Rider'),
      `Ctrl+Shift+C must copy: ${JSON.stringify(clip)}`);
  });
});

// ─── P5-Step6 (P5-AUDIT-06) — Order Detail & Admin Poster DOM Integrity ─────

describe('P5-Step6 (P5-AUDIT-06) — Order Detail & Admin Poster DOM Integrity', { skip: skipIfNoBrowser() }, () => {
  let browser, context, stub, page;

  before(async () => {
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    stub = await startUIStub(movies, { games });
    page = await context.newPage();
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 2);
  });

  after(async () => {
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('P5-S6-1: Order Detail has no duplicate poster IDs, hides broken posters independently, and does not accumulate error listeners on reopen', async () => {
    // Spy on addEventListener for #orderDetailMovies and img elements to ensure _showOrder registers 0 new error listeners
    await page.evaluate(() => {
      window.__errorListenerAdds = 0;
      const origAdd = window.EventTarget.prototype.addEventListener;
      window.__origAddEventListener = origAdd;
      window.EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (type === 'error' && this instanceof window.HTMLElement &&
            (this.id === 'orderDetailMovies' || this.classList.contains('order-detail-movie-poster'))) {
          window.__errorListenerAdds += 1;
        }
        return origAdd.call(this, type, listener, options);
      };
    });

    try {
      const orderWithMultiNoId = {
        id: 'order-s6-1',
        number: 11,
        createdAt: new Date().toISOString(),
        createdBy: 'admin',
        movies: [
          { uid: 'series:greys', id: null, title: "Grey's Anatomy", year: null, type: 'Series', poster: '/api/poster/missing' },
          { uid: 'series:dark', id: '', title: 'Dark', year: null, type: 'Series', poster: '/api/poster/0001' },
          { uid: 'game:ghost rider', title: 'Ghost Rider', type: 'Game', platforms: ['PS4', 'PS5'], poster: '/api/game-poster/missing' },
          { uid: '0001', id: '0001', title: 'Heat', year: 1995, type: 'Movie', poster: '/api/poster/0001' }
        ]
      };

      // Open Order Detail first time
      await page.evaluate(async (ord) => {
        const { store } = await import('/js/store.js');
        store.viewOrder(ord);
      }, orderWithMultiNoId);

      await page.waitForFunction(() => {
        const imgs = Array.from(document.querySelectorAll('#orderDetailMovies .order-detail-movie-poster'));
        return imgs.length === 4 && imgs[0].style.display === 'none' && imgs[2].style.display === 'none';
      }, null, { timeout: 5000 });

      const firstOpen = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll('#orderDetailMovies .order-detail-movie-poster'));
        const ids = imgs.map(img => img.getAttribute('id')).filter(Boolean);
        return {
          posterCount: imgs.length,
          posterIds: ids,
          displays: imgs.map(img => img.style.display),
          errorListenerAdds: window.__errorListenerAdds
        };
      });

      assert.equal(firstOpen.posterCount, 4);
      assert.deepEqual(firstOpen.posterIds, [], 'order-detail posters must not carry generated id attributes');
      assert.equal(firstOpen.displays[0], 'none', 'first broken Series poster hidden');
      assert.notEqual(firstOpen.displays[1], 'none', 'valid Series poster remains visible');
      assert.equal(firstOpen.displays[2], 'none', 'second broken Game poster hidden independently');
      assert.notEqual(firstOpen.displays[3], 'none', 'valid Movie poster remains visible');
      assert.equal(firstOpen.errorListenerAdds, 0, '_showOrder must not attach per-open error listeners');

      // Close and reopen twice -> delegated listener still hides broken posters without adding listeners
      for (let i = 0; i < 2; i++) {
        await page.evaluate(async () => {
          const { store } = await import('/js/store.js');
          store.clearSelectedOrder();
        });
        await page.evaluate(async ({ ord, index }) => {
          const { store } = await import('/js/store.js');
          store.viewOrder({ ...ord, number: 12 + index });
        }, { ord: orderWithMultiNoId, index: i });
        await page.waitForFunction(() => {
          const imgs = Array.from(document.querySelectorAll('#orderDetailMovies .order-detail-movie-poster'));
          return imgs.length === 4 && imgs[0].style.display === 'none' && imgs[2].style.display === 'none';
        }, null, { timeout: 5000 });
      }

      const afterReopen = await page.evaluate(() => ({
        errorListenerAdds: window.__errorListenerAdds,
        duplicateIds: Array.from(document.querySelectorAll('#orderDetailMovies [id]')).map(e => e.id)
      }));
      assert.equal(afterReopen.errorListenerAdds, 0, 'reopening Order Detail must not accumulate error listeners');
      assert.deepEqual(afterReopen.duplicateIds, [], 'no generated IDs inside #orderDetailMovies');
    } finally {
      await page.evaluate(() => {
        if (window.__origAddEventListener) {
          window.EventTarget.prototype.addEventListener = window.__origAddEventListener;
          delete window.__origAddEventListener;
        }
        return import('/js/store.js').then(m => m.store.clearSelectedOrder());
      });
    }
  });

  it('P5-S6-2: Order Detail renders single, dual, and legacy Game platforms cleanly without affecting non-Games', async () => {
    const orderMixed = {
      id: 'order-s6-2',
      number: 20,
      createdAt: new Date().toISOString(),
      createdBy: 'admin',
      movies: [
        { uid: '0001', id: '0001', title: 'Heat', year: 1995, type: 'Movie', poster: '/api/poster/0001', platforms: ['PS4'] },
        { uid: 'series:greys', id: null, title: "Grey's Anatomy", year: null, type: 'Series', poster: '/api/poster/0001' },
        { uid: 'game:ps4 only', title: 'God of War', type: 'Game', platforms: ['PS4'], poster: '/api/game-poster/gow' },
        { uid: 'game:ps5 only', title: 'Elden Ring', type: 'Game', platforms: ['PS5'], poster: '/api/game-poster/er' },
        { uid: 'game:dual', title: 'Ghost Rider', type: 'Game', platforms: ['PS5', 'PS4', 'PS6'], poster: '/api/game-poster/gr' },
        { uid: 'game:legacy', title: 'Legacy Game', type: 'Game', poster: '/api/game-poster/lg' }
      ]
    };

    await page.evaluate(async (ord) => {
      const { store } = await import('/js/store.js');
      store.viewOrder(ord);
    }, orderMixed);

    await page.waitForFunction(
      () => document.querySelectorAll('#orderDetailMovies .order-detail-movie').length === 6,
      null, { timeout: 5000 }
    );

    const rows = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('#orderDetailMovies .order-detail-movie')).map(row => ({
        title: row.querySelector('.order-detail-movie-title')?.textContent?.trim(),
        metaText: row.querySelector('.order-detail-movie-meta')?.textContent?.trim(),
        idBadge: row.querySelector('.order-detail-movie-id')?.textContent?.trim() || null,
        badges: Array.from(row.querySelectorAll('.platform-badge')).map(b => ({
          text: b.textContent.trim(),
          ps4: b.classList.contains('platform-badge--ps4'),
          ps5: b.classList.contains('platform-badge--ps5')
        }))
      }));
    });

    assert.equal(rows.length, 6);
    // Non-Game Movie: id badge present, zero platform badges
    assert.equal(rows[0].idBadge, '#0001');
    assert.deepEqual(rows[0].badges, []);
    // Non-Game Series: no id badge, no undefined, zero platform badges
    assert.equal(rows[1].idBadge, null);
    assert.deepEqual(rows[1].badges, []);
    assert.equal(/undefined|null/.test(rows[1].metaText), false);
    // PS4-only Game
    assert.equal(rows[2].idBadge, null);
    assert.deepEqual(rows[2].badges, [{ text: 'PS4', ps4: true, ps5: false }]);
    // PS5-only Game
    assert.equal(rows[3].idBadge, null);
    assert.deepEqual(rows[3].badges, [{ text: 'PS5', ps4: false, ps5: true }]);
    // Dual-platform Game (sorted PS4 then PS5, invalid PS6 excluded)
    assert.equal(rows[4].idBadge, null);
    assert.deepEqual(rows[4].badges, [
      { text: 'PS4', ps4: true, ps5: false },
      { text: 'PS5', ps4: false, ps5: true }
    ]);
    // Legacy Game without platforms: safe fallback, no badges, no undefined
    assert.equal(rows[5].idBadge, null);
    assert.deepEqual(rows[5].badges, []);
    assert.ok(rows[5].metaText.includes('Game'), `legacy game keeps type text: ${rows[5].metaText}`);
    assert.equal(/undefined|null/.test(rows[5].metaText), false);

    await page.evaluate(() => import('/js/store.js').then(m => m.store.clearSelectedOrder()));
  });

  it('P5-S6-3: Admin selection posters omit admin-poster-* IDs for UIDs with spaces/colons/apostrophes while preserving Step 5 incremental updates and broken-poster fallback', async () => {
    const initialItems = [
      { uid: 'game:ghost rider', title: 'Ghost Rider', type: 'Game', platforms: ['PS4'], poster: '/api/game-poster/ghost%20rider' },
      { uid: "series:grey's anatomy", id: null, title: "Grey's Anatomy", year: null, type: 'Series', poster: '/api/poster/missing' }
    ];

    await page.evaluate(async (items) => {
      const { store } = await import('/js/store.js');
      store._set({ role: 'admin', isAdminConnected: true, adminSelectionUpdatedAt: Date.now(), adminSelection: items });
    }, initialItems);

    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('#adminSelectionList .admin-selection-item');
      const brokenImg = rows[1]?.querySelector('.admin-selection-poster');
      return rows.length === 2 && brokenImg && brokenImg.style.display === 'none';
    }, null, { timeout: 5000 });

    const beforePatch = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#adminSelectionList .admin-selection-item'));
      window.__s6GameRow = rows[0];
      return {
        uids: rows.map(r => r.dataset.uid),
        posterIds: rows.map(r => r.querySelector('.admin-selection-poster')?.getAttribute('id')),
        anyAdminPosterId: document.querySelectorAll('[id^="admin-poster-"]').length,
        gameMeta: rows[0].querySelector('.admin-selection-meta')?.textContent?.trim(),
        brokenDisplay: rows[1].querySelector('.admin-selection-poster')?.style.display
      };
    });

    assert.deepEqual(beforePatch.uids, ['game:ghost rider', "series:grey's anatomy"]);
    assert.deepEqual(beforePatch.posterIds, [null, null], 'admin posters must not carry generated id attributes');
    assert.equal(beforePatch.anyAdminPosterId, 0, 'no admin-poster-* IDs in DOM');
    assert.equal(beforePatch.gameMeta, 'PS4');
    assert.equal(beforePatch.brokenDisplay, 'none', 'broken poster hides via delegated error listener');

    // Incremental update: update game platforms without replacing row DOM node
    const updatedItems = [
      { ...initialItems[0], platforms: ['PS4', 'PS5'] },
      initialItems[1]
    ];
    await page.evaluate(async (items) => {
      const { store } = await import('/js/store.js');
      store._set({ adminSelectionUpdatedAt: Date.now(), adminSelection: items });
    }, updatedItems);

    await page.waitForFunction(() => {
      const row = document.querySelector('#adminSelectionList .admin-selection-item');
      const meta = row?.querySelector('.admin-selection-meta')?.textContent || '';
      return meta.includes('PS4') && meta.includes('PS5');
    }, null, { timeout: 5000 });

    const afterPatch = await page.evaluate(() => {
      const row = document.querySelector('#adminSelectionList .admin-selection-item');
      return {
        sameNode: row === window.__s6GameRow,
        meta: row?.querySelector('.admin-selection-meta')?.textContent?.trim(),
        anyAdminPosterId: document.querySelectorAll('[id^="admin-poster-"]').length
      };
    });
    assert.equal(afterPatch.sameNode, true, 'Step 5 keyed incremental patching preserves row DOM identity');
    assert.equal(afterPatch.meta, 'PS4 • PS5');
    assert.equal(afterPatch.anyAdminPosterId, 0);
  });
});
