'use strict';
/**
 * Sticky .category-banner UI verification (desktop + mobile, movies + games,
 * dark/light × gaming themes, z-index layering, no double scrollbar, and
 * selection-without-scroll-loss preservation).
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

let chromium;
try { chromium = require('playwright').chromium; } catch {}
const { startUIStub } = require('../helpers/ui-stub');
const skipIfNoBrowser = () => chromium ? false : { skip: 'Playwright browsers not installed' };

function makeMovies(n = 80) {
  const genresPool = [['Animation'], ['Action'], ['Drama'], ['Sci-Fi']];
  const out = [];
  for (let i = 1; i <= n; i++) {
    const id = String(i).padStart(4, '0');
    const isAnim = i % 2 === 0;
    out.push({
      uid: id,
      id,
      title: `Catalog Movie ${i}`,
      year: 2010 + (i % 15),
      genres: isAnim ? ['Animation'] : genresPool[i % genresPool.length],
      type: isAnim ? 'Animation' : 'Movie',
      poster: `/api/poster/${id}`,
      imdbRating: 7.5,
      plotSummary: null
    });
  }
  return out;
}

function makeGames(n = 48) {
  const platformsPool = [['PS5'], ['PS4', 'PS5'], ['PC'], ['Xbox']];
  const out = [];
  for (let i = 1; i <= n; i++) {
    const title = `Catalog Game ${String(i).padStart(2, '0')}`;
    out.push({
      uid: `game:${title.toLowerCase()}`,
      title,
      platforms: platformsPool[i % platformsPool.length],
      type: 'Game',
      poster: `/api/game-poster/${encodeURIComponent(title.toLowerCase())}`
    });
  }
  return out;
}

function parseRgbAlpha(colorStr) {
  const m = String(colorStr || '').match(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*([\d.]+))?\s*\)/i);
  assert.ok(m, `expected rgb/rgba color, got: ${colorStr}`);
  return m[1] === undefined ? 1 : Number(m[1]);
}

describe('Sticky category banner — desktop & mobile, movies & games', { skip: skipIfNoBrowser() }, () => {
  let browser, stub;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub(makeMovies(80), { games: makeGames(48) });
  });

  after(async () => {
    if (stub) await stub.close();
    if (browser) await browser.close();
  });

  it('sticks to top of .main-content on desktop scroll (movies + selected category), opaque background, proper z-index, no double scrollbar', async () => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 800 } });
    const page = await context.newPage();
    try {
      await page.goto(`http://localhost:${stub.port}/`);
      await page.waitForFunction(() =>
        !document.querySelector('#initialLoader') &&
        document.querySelectorAll('movie-card').length >= 20
      );

      // Select Animation category («انیمیشن») via store
      await page.evaluate(async () => {
        const { store } = await import('/js/store.js');
        store.selectCategory('Animation');
      });
      await page.waitForFunction(() =>
        document.querySelector('#categoryBannerName')?.textContent.trim() === 'انیمیشن'
      );

      // Verify scroll container is .main-content and .movie-grid-container has no nested scrollbar
      const initial = await page.evaluate(() => {
        const main = document.querySelector('#mainContent');
        const banner = document.querySelector('#categoryBanner');
        const gridContainer = document.querySelector('#gridContainer');
        const header = document.querySelector('.app-header');
        const cardBadge = document.querySelector('.movie-card-id-badge');
        const csBanner = getComputedStyle(banner);
        const csGrid = getComputedStyle(gridContainer);
        const csHeader = getComputedStyle(header);
        const csBadge = cardBadge ? getComputedStyle(cardBadge) : null;
        const parseZ = (v) => (v && v !== 'auto' ? Number(v) : 0);
        return {
          mainOverflowY: getComputedStyle(main).overflowY,
          mainScrollable: main.scrollHeight > main.clientHeight + 100,
          gridOverflowY: csGrid.overflowY,
          position: csBanner.position,
          top: csBanner.top,
          bgColor: csBanner.backgroundColor,
          bgImage: csBanner.backgroundImage,
          borderBottomColor: csBanner.borderBottomColor,
          bannerZ: parseZ(csBanner.zIndex),
          headerZ: parseZ(csHeader.zIndex),
          cardZ: csBadge ? parseZ(csBadge.zIndex) : 0,
          mainTop: main.getBoundingClientRect().top,
          bannerTopBefore: banner.getBoundingClientRect().top,
          bannerHeight: banner.getBoundingClientRect().height
        };
      });

      assert.equal(initial.mainOverflowY, 'auto');
      assert.equal(initial.mainScrollable, true, 'catalog must be tall enough to scroll');
      assert.notEqual(initial.gridOverflowY, 'auto', 'gridContainer must not have a nested scrollbar');
      assert.notEqual(initial.gridOverflowY, 'scroll', 'gridContainer must not have a nested scrollbar');
      assert.equal(initial.position, 'sticky');
      assert.equal(initial.top, '0px');
      assert.equal(parseRgbAlpha(initial.bgColor), 1, `banner background-color must be opaque: ${initial.bgColor}`);
      assert.match(initial.bgImage, /linear-gradient\(rgba\(/, `banner must composite tint via linear-gradient: ${initial.bgImage}`);
      assert.ok(initial.bannerZ > initial.cardZ, `banner z-index (${initial.bannerZ}) must be above card (${initial.cardZ})`);
      assert.ok(initial.bannerZ < initial.headerZ, `banner z-index (${initial.bannerZ}) must be below header (${initial.headerZ})`);
      assert.ok(Math.abs(initial.bannerTopBefore - initial.mainTop) <= 2, 'banner starts at top of mainContent');

      // Scroll down deep into the catalog
      const scrolled = await page.evaluate(() => {
        const main = document.querySelector('#mainContent');
        main.scrollTop = 500;
        const banner = document.querySelector('#categoryBanner');
        const mainRect = main.getBoundingClientRect();
        const bannerRect = banner.getBoundingClientRect();
        // Verify hit-testing at banner center hits the banner (not a scrolled card underneath)
        const hit = document.elementFromPoint(
          bannerRect.left + bannerRect.width / 2,
          bannerRect.top + bannerRect.height / 2
        );
        return {
          scrollTop: main.scrollTop,
          mainTop: mainRect.top,
          bannerTop: bannerRect.top,
          bannerBottom: bannerRect.bottom,
          bannerWidth: bannerRect.width,
          mainClientWidth: main.clientWidth,
          hitInsideBanner: Boolean(hit && banner.contains(hit)),
          nameText: document.querySelector('#categoryBannerName')?.textContent.trim()
        };
      });

      assert.ok(scrolled.scrollTop >= 400, `expected scrolled catalog, got scrollTop=${scrolled.scrollTop}`);
      assert.ok(Math.abs(scrolled.bannerTop - scrolled.mainTop) <= 2,
        `banner must stay stuck at top of mainContent (bannerTop=${scrolled.bannerTop}, mainTop=${scrolled.mainTop})`);
      assert.ok(scrolled.bannerBottom > scrolled.bannerTop, 'banner must remain visible');
      assert.equal(scrolled.hitInsideBanner, true, 'banner must paint above scrolled cards and receive pointer events');
      assert.equal(scrolled.nameText, 'انیمیشن');

      // Selecting a card while scrolled must preserve scrollTop and keep banner stuck (FE-01)
      const afterSelect = await page.evaluate(() => {
        const main = document.querySelector('#mainContent');
        const beforeScroll = main.scrollTop;
        const cards = [...document.querySelectorAll('movie-card')];
        const target = cards[Math.min(10, cards.length - 1)];
        const selectBtn = target.querySelector('[data-action="select"]');
        selectBtn.click();
        const banner = document.querySelector('#categoryBanner');
        return {
          beforeScroll,
          afterScroll: main.scrollTop,
          mainTop: main.getBoundingClientRect().top,
          bannerTop: banner.getBoundingClientRect().top
        };
      });

      assert.equal(afterSelect.afterScroll, afterSelect.beforeScroll, 'selecting a card must not reset scrollTop');
      assert.ok(Math.abs(afterSelect.bannerTop - afterSelect.mainTop) <= 2, 'banner must stay stuck after card selection');
    } finally {
      await context.close();
    }
  });

  it('stays sticky in games mode and preserves opaque theme-composited background across all 4 theme combinations', async () => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 800 } });
    const page = await context.newPage();
    try {
      await page.goto(`http://localhost:${stub.port}/`);
      await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 20);

      // Switch to Games mode
      await page.evaluate(async () => {
        const { store } = await import('/js/store.js');
        await store.setMediaMode('games');
      });
      await page.waitForFunction(() =>
        document.querySelector('#categoryBannerName')?.textContent.trim() === 'همه بازی‌ها' &&
        document.querySelectorAll('movie-card').length >= 20
      );

      // Scroll down in games mode and check sticky pinning
      const gamesScrolled = await page.evaluate(() => {
        const main = document.querySelector('#mainContent');
        main.scrollTop = 600;
        const banner = document.querySelector('#categoryBanner');
        const mainRect = main.getBoundingClientRect();
        const bannerRect = banner.getBoundingClientRect();
        return {
          scrollTop: main.scrollTop,
          mainTop: mainRect.top,
          bannerTop: bannerRect.top,
          label: document.querySelector('#categoryBannerName')?.textContent.trim()
        };
      });

      assert.ok(gamesScrolled.scrollTop >= 400, 'games catalog must scroll');
      assert.ok(Math.abs(gamesScrolled.bannerTop - gamesScrolled.mainTop) <= 2,
        `banner must stay stuck in games mode (bannerTop=${gamesScrolled.bannerTop}, mainTop=${gamesScrolled.mainTop})`);
      assert.equal(gamesScrolled.label, 'همه بازی‌ها');

      // Check opaque background surface adapts across all 4 theme combinations (dark/light × gaming on/off)
      const themeChecks = await page.evaluate(() => {
        const banner = document.querySelector('#categoryBanner');
        const html = document.documentElement;
        const combos = [
          { theme: 'dark', gaming: false },
          { theme: 'light', gaming: false },
          { theme: 'dark', gaming: true },
          { theme: 'light', gaming: true }
        ];
        return combos.map(({ theme, gaming }) => {
          html.setAttribute('data-theme', theme);
          if (gaming) html.setAttribute('data-gaming', 'true');
          else html.removeAttribute('data-gaming');
          const cs = getComputedStyle(banner);
          return {
            theme,
            gaming,
            bgColor: cs.backgroundColor,
            bgImage: cs.backgroundImage
          };
        });
      });

      for (const check of themeChecks) {
        assert.equal(parseRgbAlpha(check.bgColor), 1,
          `theme=${check.theme} gaming=${check.gaming} must have opaque base bg, got ${check.bgColor}`);
        assert.match(check.bgImage, /linear-gradient\(rgba\(/,
          `theme=${check.theme} gaming=${check.gaming} must retain category tint gradient, got ${check.bgImage}`);
      }
      assert.notEqual(themeChecks[0].bgColor, themeChecks[1].bgColor, 'dark and light themes must produce distinct opaque banner surfaces');
      assert.notEqual(themeChecks[2].bgColor, themeChecks[3].bgColor, 'gaming dark and gaming light must produce distinct opaque banner surfaces');
    } finally {
      await context.close();
    }
  });

  it('stays sticky at full width on mobile viewport (390×844) without layout shift', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    try {
      await page.goto(`http://localhost:${stub.port}/`);
      await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 20);

      const mobileState = await page.evaluate(() => {
        const main = document.querySelector('#mainContent');
        const banner = document.querySelector('#categoryBanner');
        const beforeRect = banner.getBoundingClientRect();
        main.scrollTop = 700;
        const mainRect = main.getBoundingClientRect();
        const afterRect = banner.getBoundingClientRect();
        const cs = getComputedStyle(banner);
        return {
          scrollTop: main.scrollTop,
          mainTop: mainRect.top,
          mainWidth: mainRect.width,
          beforeWidth: beforeRect.width,
          afterTop: afterRect.top,
          afterWidth: afterRect.width,
          bgColor: cs.backgroundColor,
          position: cs.position
        };
      });

      assert.equal(mobileState.position, 'sticky');
      assert.ok(mobileState.scrollTop >= 500, 'mobile catalog must scroll');
      assert.ok(Math.abs(mobileState.afterTop - mobileState.mainTop) <= 2,
        `mobile banner must stay stuck at top of mainContent (afterTop=${mobileState.afterTop}, mainTop=${mobileState.mainTop})`);
      assert.ok(Math.abs(mobileState.afterWidth - mobileState.mainWidth) <= 2,
        `mobile banner must span full width (bannerWidth=${mobileState.afterWidth}, mainWidth=${mobileState.mainWidth})`);
      assert.equal(mobileState.beforeWidth, mobileState.afterWidth, 'no horizontal layout shift when sticking on mobile');
      assert.equal(parseRgbAlpha(mobileState.bgColor), 1, 'mobile banner background must be opaque');
    } finally {
      await context.close();
    }
  });
});
