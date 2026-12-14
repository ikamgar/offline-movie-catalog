'use strict';
/**
 * P5b — CSS consolidation + accessibility unit tests (D6, D7 / FE-10, FE-14).
 *
 * 1. z-index: no hard-coded numbers anywhere in css/ or js/ (tokens only)
 * 2. prefers-reduced-motion block exists and freezes animation/transition
 *    while keeping the loader spinner (essential indicator)
 * 3. every var(--...) used in css/ has a definition (catches dead tokens)
 * 4. WCAG 2.1 AA contrast matrix for the dark, light AND gaming theme
 *    scopes (4.5:1 normal text, 3:1 large text / UI components)
 * 5. gaming gradient button labels (flipped from todo in P5c)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const CSS_FILES = [
  'css/themes.css',
  'css/main.css',
  'css/components.css',
  'css/modals.css',
  'css/admin.css',
  'css/mobile.css',
  'css/print.css'
];

const JS_FILES = (function collectJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) out.push(...collectJs(rel));
    else if (e.name.endsWith('.js')) out.push(rel);
  }
  return out;
})('js');

// ─── tiny CSS helpers ────────────────────────────────────────────────────────

function braceBlock(css, startIndex) {
  // startIndex points at '{'; returns inner text
  let depth = 1;
  let i = startIndex + 1;
  while (i < css.length && depth > 0) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') depth--;
    i++;
  }
  return css.slice(startIndex + 1, i - 1);
}

function blockFor(css, selectorPattern) {
  const m = css.match(selectorPattern);
  if (!m) return null;
  return braceBlock(css, m.index + m[0].length - 1);
}

function declsOf(block) {
  const map = {};
  if (!block) return map;
  for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    map[m[1]] = m[2].trim();
  }
  return map;
}

// ─── colour maths (sRGB, WCAG 2.1) ──────────────────────────────────────────

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16)
  ];
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg, bg) {
  const a = luminance(fg);
  const b = luminance(bg);
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

function isHex(v) {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim());
}

// ─── theme scopes ───────────────────────────────────────────────────────────

function themeScopes() {
  const css = read('css/themes.css');
  const base = declsOf(blockFor(css, /:root\s*\{/));
  const dark = declsOf(blockFor(css, /\[data-theme="dark"\],\s*:root\s*\{/));
  const light = declsOf(blockFor(css, /\[data-theme="light"\]\s*\{/));
  const gaming = declsOf(blockFor(css, /\[data-gaming="true"\]\s*\{/));
  const gamingLight = declsOf(blockFor(css, /\[data-gaming="true"\]\[data-theme="light"\]\s*\{/));
  const darkScope = { ...base, ...dark };
  // Real cascade for <html data-theme="light" data-gaming="true">:
  // dark base → light block → gaming block (later in source) → gamingLight block
  return {
    dark: darkScope,
    light: { ...darkScope, ...light },
    gaming: { ...darkScope, ...gaming },
    gamingLight: { ...darkScope, ...light, ...gaming, ...gamingLight }
  };
}

// ─── 1. z-index tokens only ─────────────────────────────────────────────────

test('D6/FE-10: css/ has no hard-coded z-index values (var(--z-*) only)', () => {
  const offenders = [];
  for (const f of CSS_FILES) {
    const lines = read(f).split('\n');
    lines.forEach((line, i) => {
      // token definitions are "--z-name: 123" and do not use the z-index property
      if (/z-index\s*:\s*\d/.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `hard-coded z-index found:\n${offenders.join('\n')}`);
});

test('D6/FE-10: js/ sets no numeric z-index (styles moved to css tokens)', () => {
  const offenders = [];
  for (const f of JS_FILES) {
    const lines = read(f).split('\n');
    lines.forEach((line, i) => {
      if (/z-index\s*:\s*\d/.test(line) || /\.zIndex\s*=\s*\d/.test(line)) {
        offenders.push(`${f}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `hard-coded z-index in JS found:\n${offenders.join('\n')}`);
});

test('D6: z-index scale is complete and ordered', () => {
  const base = declsOf(blockFor(read('css/themes.css'), /:root\s*\{/));
  const names = ['--z-base', '--z-raised', '--z-panel-head', '--z-dropdown', '--z-sticky', '--z-overlay', '--z-modal', '--z-toast'];
  let prev = -1;
  for (const n of names) {
    assert.ok(n in base, `missing z token ${n}`);
    const v = Number(base[n]);
    assert.ok(v > prev, `${n}=${v} must be greater than the previous step`);
    prev = v;
  }
});

// ─── 2. reduced motion ──────────────────────────────────────────────────────

test('D7/FE-14: prefers-reduced-motion freezes motion but keeps the loader spinner', () => {
  const main = read('css/main.css');
  const m = main.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*$/);
  assert.ok(m, 'main.css must end with a @media (prefers-reduced-motion: reduce) block');
  const block = m[0];
  assert.match(block, /animation-duration:\s*0\.01ms\s*!important/, 'must freeze animations');
  assert.match(block, /transition-duration:\s*0\.01ms\s*!important/, 'must freeze transitions');
  assert.match(block, /\.initial-spinner\s*\{[^}]*animation:\s*spin\s+0\.7s/, 'loader spinner must keep spinning (essential indicator)');
  assert.match(read('index.html'), /@keyframes\s+spin/, 'spin keyframes must still be defined');
});

// ─── 3. every var() resolves ────────────────────────────────────────────────

test('D6: every custom property used in css/ is defined somewhere in css/', () => {
  const defs = new Set();
  const uses = new Map(); // token -> file:line
  for (const f of CSS_FILES) {
    const text = read(f);
    for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) defs.add(m[1]);
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/var\(\s*(--[\w-]+)/g)) {
        if (!uses.has(m[1])) uses.set(m[1], `${f}:${i + 1}`);
      }
    });
  }
  const missing = [];
  for (const [token, where] of uses) {
    if (!defs.has(token)) missing.push(`${token} used at ${where} but never defined`);
  }
  assert.deepEqual(missing, [], missing.join('\n'));
});

// ─── 4. WCAG contrast matrix (dark + light) ─────────────────────────────────

const PAIRS = [
  // [fg, bg, kind]  kind: text=4.5, large=3.0, ui=3.0
  ['--color-text-primary', '--color-bg-primary', 'text'],
  ['--color-text-primary', '--color-bg-secondary', 'text'],
  ['--color-text-primary', '--color-bg-tertiary', 'text'],
  ['--color-text-primary', '--color-surface-card', 'text'],
  ['--color-text-primary', '--color-surface-input', 'text'],
  ['--color-text-secondary', '--color-bg-primary', 'text'],
  ['--color-text-secondary', '--color-bg-secondary', 'text'],
  ['--color-text-secondary', '--color-bg-tertiary', 'text'],
  ['--color-text-secondary', '--color-surface-input', 'text'],
  ['--color-text-tertiary', '--color-bg-primary', 'text'],
  ['--color-text-tertiary', '--color-bg-secondary', 'text'],
  ['--color-text-tertiary', '--color-bg-tertiary', 'text'],
  ['--color-text-tertiary', '--color-surface-input', 'text'],
  ['--color-text-muted', '--color-bg-secondary', 'text'],
  ['--color-text-muted', '--color-bg-tertiary', 'text'],
  ['--color-text-muted', '--color-bg-primary', 'text'],
  ['--color-text-accent', '--color-bg-primary', 'text'],
  ['--color-text-accent', '--color-bg-secondary', 'text'],
  ['--color-accent-danger', '--color-bg-secondary', 'text'], // required asterisk
  ['--color-accent-primary', '--color-bg-secondary', 'ui'],   // borders / focus (UI ≥3)
  ['--color-border-focus', '--color-bg-primary', 'ui'],       // focus ring
  ['--color-border-focus', '--color-bg-secondary', 'ui'],
  ['#ffffff', '--color-accent-primary', 'text'],              // primary button label
  ['#ffffff', '--color-accent-primary-hover', 'text'],
  ['#ffffff', '--color-accent-primary-active', 'text'],
  ['#ffffff', '--gradient-stop-0', 'text'],                   // gradient badge label
  ['#ffffff', '--gradient-stop-1', 'text'],
  ['--color-accent-success', '--color-bg-tertiary', 'large'], // diag number (32px bold)
  ['--color-accent-warning', '--color-bg-tertiary', 'large']
];

function gradientStops(token) {
  const g = token.trim();
  const stops = g.matchAll(/#[0-9a-fA-F]{6}/g);
  const out = [...stops].map((m) => m[0]);
  return out;
}

function resolve(scope, fgTok, bgTok) {
  let fg = fgTok;
  let bg = bgTok;
  if (fg.startsWith('--')) fg = scope[fg];
  if (bg.startsWith('--')) bg = scope[bg];
  if (bgTok === '--gradient-stop-0') bg = gradientStops(scope['--gradient-accent'])[0];
  if (bgTok === '--gradient-stop-1') bg = gradientStops(scope['--gradient-accent'])[1];
  if (!isHex(fg) || !isHex(bg)) return null;
  return { fg: fg.trim(), bg: bg.trim() };
}

function threshold(kind) {
  return kind === 'text' ? 4.5 : 3.0;
}

for (const theme of ['dark', 'light', 'gaming', 'gamingLight']) {
  test(`D7/FE-14: WCAG AA contrast — ${theme} theme pairs`, () => {
    const scope = themeScopes()[theme];
    const failures = [];
    for (const [fgTok, bgTok, kind] of PAIRS) {
      const pair = resolve(scope, fgTok, bgTok);
      if (!pair) {
        failures.push(`unresolvable pair ${fgTok} on ${bgTok} (non-hex or missing token)`);
        continue;
      }
      const ratio = contrast(pair.fg, pair.bg);
      if (ratio + 1e-9 < threshold(kind)) {
        failures.push(
          `${fgTok} (${pair.fg}) on ${bgTok} (${pair.bg}) = ${ratio.toFixed(2)} < ${threshold(kind)}`
        );
      }
    }
    assert.deepEqual(failures, [], failures.join('\n'));
  });
}

// ─── 5. gaming gradient (flipped from todo in P5c) ──────────────────────────

for (const [theme, key] of [['dark', 'gaming'], ['light', 'gamingLight']]) {
  test(`P5c: gaming ${theme} gradient button labels ≥ 4.5`, () => {
    const scope = themeScopes()[key];
    const stops = gradientStops(scope['--gradient-accent']);
    const worst = Math.min(contrast('#ffffff', stops[0]), contrast('#ffffff', stops[1]));
    assert.ok(worst >= 4.5, `white on gaming gradient = ${worst.toFixed(2)}`);
  });
}

// ─── 6. Step 8: composited Admin status contrast, focus rings & CSS polish ───

function compositeRgbaOverHex(rgbaStr, bgHex) {
  const m = rgbaStr.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  assert.ok(m, `expected rgb/rgba colour, got: ${rgbaStr}`);
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const a = m[4] !== undefined ? Number(m[4]) : 1;
  const [br, bg, bb] = hexToRgb(bgHex);
  const comp = [
    Math.round(r * a + br * (1 - a)),
    Math.round(g * a + bg * (1 - a)),
    Math.round(b * a + bb * (1 - a))
  ];
  return `#${comp.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

test('P5-S8-03: css/admin.css avoids hardcoded dark-only status hexes', () => {
  const adminCss = read('css/admin.css');
  for (const hex of ['#22c55e', '#ef4444', '#fbbf24', '#34d399']) {
    assert.ok(!adminCss.toLowerCase().includes(hex), `hardcoded status hex ${hex} must not remain in css/admin.css`);
  }
});

for (const theme of ['dark', 'light', 'gaming', 'gamingLight']) {
  test(`P5-S8-03: Admin connection status & order status chips meet WCAG AA (≥ 4.5:1 composited) — ${theme}`, () => {
    const scope = themeScopes()[theme];
    const baseBg = scope['--color-bg-secondary'];
    assert.ok(isHex(baseBg), `--color-bg-secondary must resolve to hex in ${theme}`);

    const connConnected = contrast(scope['--color-accent-success'], baseBg);
    const connDisconnected = contrast(scope['--color-accent-danger'], baseBg);
    assert.ok(connConnected >= 4.5, `${theme} .admin-connection-status.connected = ${connConnected.toFixed(2)} < 4.5`);
    assert.ok(connDisconnected >= 4.5, `${theme} .admin-connection-status.disconnected = ${connDisconnected.toFixed(2)} < 4.5`);

    const chipNewBg = compositeRgbaOverHex(scope['--color-surface-banner'], baseBg);
    const chipNewRatio = contrast(scope['--color-text-accent'], chipNewBg);
    assert.ok(chipNewRatio >= 4.5, `${theme} .order-status-chip.new = ${chipNewRatio.toFixed(2)} < 4.5`);

    const adminCss = read('css/admin.css');
    const prepTintMatch = adminCss.match(/\.order-status-chip\.preparing\s*\{[\s\S]*?linear-gradient\(\s*(rgba\([^)]+\))/);
    const doneTintMatch = adminCss.match(/\.order-status-chip\.done\s*\{[\s\S]*?linear-gradient\(\s*(rgba\([^)]+\))/);
    assert.ok(prepTintMatch, 'css/admin.css must composite .order-status-chip.preparing over --color-bg-secondary');
    assert.ok(doneTintMatch, 'css/admin.css must composite .order-status-chip.done over --color-bg-secondary');

    const chipPrepBg = compositeRgbaOverHex(prepTintMatch[1], baseBg);
    const chipPrepRatio = contrast(scope['--color-accent-warning'], chipPrepBg);
    assert.ok(chipPrepRatio >= 4.5, `${theme} .order-status-chip.preparing = ${chipPrepRatio.toFixed(2)} < 4.5`);

    const chipDoneBg = compositeRgbaOverHex(doneTintMatch[1], baseBg);
    const chipDoneRatio = contrast(scope['--color-accent-success'], chipDoneBg);
    assert.ok(chipDoneRatio >= 4.5, `${theme} .order-status-chip.done = ${chipDoneRatio.toFixed(2)} < 4.5`);
  });
}

test('P5-S8-05: Admin, Order Detail, Change Password, Edit/Add inputs & textareas preserve :focus-visible rings', () => {
  const mainCss = read('css/main.css');
  const adminCss = read('css/admin.css');
  const componentsCss = read('css/components.css');

  assert.match(mainCss, /textarea:focus-visible[\s\S]*?outline:\s*2px\s+solid\s+var\(--color-border-focus\)/);
  assert.ok(!/outline\s*:\s*none/.test(adminCss), 'css/admin.css must not suppress focus outlines with outline: none');

  for (const sel of [
    '.order-filter-select:focus-visible',
    '.order-filter-date:focus-visible',
    '.order-detail-field input:focus-visible',
    '.order-detail-field textarea:focus-visible',
    '.change-password-field input:focus-visible'
  ]) {
    assert.ok(adminCss.includes(sel), `css/admin.css must define ${sel}`);
  }
  assert.match(adminCss, /var\(--color-focus-ring\)/);

  const editFocusBlock = blockFor(componentsCss, /\.edit-form-group input:focus,\s*\.edit-form-group textarea:focus\s*\{/);
  assert.ok(editFocusBlock, 'components.css must style .edit-form-group input/textarea:focus');
  assert.ok(!/outline\s*:\s*none/.test(editFocusBlock), '.edit-form-group :focus must not use outline: none');
  assert.match(componentsCss, /\.edit-form-group input:focus-visible,\s*\.edit-form-group textarea:focus-visible[\s\S]*?outline:\s*2px\s+solid\s+var\(--color-border-focus\)/);
});

test('P5-S8-01 / S8-04 / S8-06 / S8-08 / S8-09: Responsive drawer, diagnostics classes, touch edit CTA & CSS polish', () => {
  const mainCss = read('css/main.css');
  const mobileCss = read('css/mobile.css');
  const adminCss = read('css/admin.css');
  const componentsCss = read('css/components.css');
  const diagJs = read('js/components/diagnostics-modal.js');

  assert.match(mainCss, /app-root\s*\{[\s\S]*?height:\s*100vh;\s*height:\s*100dvh;/);
  const main900 = blockFor(mainCss, /@media\s*\(max-width:\s*900px\)\s*\{/);
  assert.ok(main900 && !/\badmin-panel\b/.test(main900), 'css/main.css @media (max-width: 900px) must not duplicate admin-panel drawer rules');

  const mobile900 = blockFor(mobileCss, /@media\s*\(max-width:\s*900px\)\s*\{/);
  assert.ok(mobile900, 'css/mobile.css must define @media (max-width: 900px)');
  assert.match(mobile900, /admin-panel\.open:not\(\.hidden\)[\s\S]*?transform:\s*none;[\s\S]*?overflow:\s*visible;/);
  assert.match(mobile900, /admin-panel:not\(\.open\)\s+\.order-detail-overlay[\s\S]*?visibility:\s*hidden;[\s\S]*?pointer-events:\s*none;/);

  const touchBlock = blockFor(mobileCss, /@media\s*\(hover:\s*none\)\s+and\s+\(pointer:\s*coarse\)\s*\{/);
  assert.ok(touchBlock && touchBlock.includes('.movie-card-edit-btn'), 'coarse-pointer media query must expose .movie-card-edit-btn');

  assert.match(componentsCss, /\.diag-issue-item\s*\{[\s\S]*?overflow-wrap:\s*anywhere;/);
  assert.ok(!/\bstyle="/.test(diagJs), 'js/components/diagnostics-modal.js must use CSS classes instead of inline style attributes');

  const disabledRule = blockFor(adminCss, /\.admin-panel-actions\s+\.btn:disabled,[\s\S]*?\.admin-panel-actions\s+\.btn:disabled:hover\s*\{/);
  assert.ok(disabledRule && !/!important/.test(disabledRule), '.admin-panel-actions .btn:disabled must not rely on !important');
  assert.match(adminCss, /\.order-card-actions\s+\.btn-ghost:hover\s*\{[\s\S]*?var\(--color-bg-elevated\)/);
});

test('Sticky category banner: sticks to top of .main-content with opaque surface, proper z-index, and no double scrollbar', () => {
  const mainCss = read('css/main.css');
  const gridJs = read('js/components/movie-grid.js');

  const bannerBlock = blockFor(mainCss, /\.category-banner\s*\{/);
  assert.ok(bannerBlock, 'css/main.css must define .category-banner');
  assert.match(bannerBlock, /position:\s*sticky;/, '.category-banner must be position: sticky');
  assert.match(bannerBlock, /top:\s*0;/, '.category-banner must stick at top: 0');
  assert.match(bannerBlock, /z-index:\s*var\(--z-panel-head\);/, '.category-banner must sit above cards and below header/modals');
  assert.match(bannerBlock, /background-color:\s*var\(--color-bg-primary\);/, '.category-banner must have opaque theme surface base');
  assert.match(bannerBlock, /background-image:\s*linear-gradient\(var\(--category-banner-tint\),\s*var\(--category-banner-tint\)\);/, '.category-banner must composite category tint over opaque surface');

  const gridContainerBlock = blockFor(mainCss, /\.movie-grid-container\s*\{/);
  assert.ok(gridContainerBlock, 'css/main.css must define .movie-grid-container');
  assert.ok(!/overflow-y:\s*(auto|scroll)/.test(gridContainerBlock), '.movie-grid-container must not create a nested scrollbar');

  const main600 = blockFor(mainCss, /@media\s*\(max-width:\s*600px\)\s*\{/);
  assert.ok(main600 && !/width:\s*280px/.test(main600), 'css/main.css max-width: 600px must not shrink .category-banner to 280px');

  assert.match(gridJs, /--category-banner-tint:\$\{bgColor\}/, 'movie-grid.js render() must set --category-banner-tint');
  assert.match(gridJs, /setProperty\('--category-banner-tint',\s*bgColor\)/, 'movie-grid.js _updateCategoryBanner() must update --category-banner-tint');
  assert.ok(!/banner\.style\.background\s*=/.test(gridJs), 'movie-grid.js must not overwrite opaque background shorthand with translucent rgba');
});

test('PS4/PS5 labels: Latin PS4/PS5 everywhere in js/, no Persian پلی‌استیشن text remains, with LTR bidi isolation', () => {
  const offenders = [];
  for (const f of JS_FILES) {
    const content = read(f);
    if (/پلی[‌\s]?استیشن/.test(content)) {
      offenders.push(f);
    }
  }
  assert.deepEqual(offenders, [], `Persian PlayStation display text must not remain in js/: ${offenders.join(', ')}`);

  const sidebarJs = read('js/components/genre-sidebar.js');
  const gridJs = read('js/components/movie-grid.js');

  assert.match(sidebarJs, /value:\s*'PS4',\s*label:\s*'PS4'/);
  assert.match(sidebarJs, /value:\s*'PS5',\s*label:\s*'PS5'/);
  assert.match(sidebarJs, /class="platform-label"\s+dir="ltr"/, 'sidebar platform labels must isolate LTR inside RTL');

  assert.match(gridJs, /'PS4':\s*'PS4'/);
  assert.match(gridJs, /'PS5':\s*'PS5'/);
  assert.match(gridJs, /selectedCategory === 'PS4' \|\| selectedCategory === 'PS5' \? 'ltr' : 'auto'/);
});

test('PS4/PS5 badge & category visual identity: distinct PlayStation blue (PS4) vs light/white with dark text (PS5), WCAG AA readable', () => {
  const componentsCss = read('css/components.css');
  const mainCss = read('css/main.css');
  const sidebarJs = read('js/components/genre-sidebar.js');
  const gridJs = read('js/components/movie-grid.js');

  const badgeBase = blockFor(componentsCss, /\.platform-badge\s*\{/);
  const ps4Block = blockFor(componentsCss, /\.platform-badge--ps4\s*\{/);
  const ps5Block = blockFor(componentsCss, /\.platform-badge--ps5\s*\{/);
  assert.ok(badgeBase && ps4Block && ps5Block, 'platform badge rules must exist in css/components.css');

  assert.match(badgeBase, /direction:\s*ltr;/);
  assert.match(badgeBase, /unicode-bidi:\s*isolate;/);
  assert.match(mainCss, /\.platform-label\s*\{[\s\S]*?unicode-bidi:\s*isolate;/);

  // Extract badge text colors and gradient stops
  const ps4Color = ps4Block.match(/color:\s*(#[0-9a-fA-F]{6})/)?.[1];
  const ps5Color = ps5Block.match(/color:\s*(#[0-9a-fA-F]{6})/)?.[1];
  const ps4Stops = gradientStops(ps4Block.match(/background:\s*([^;]+);/)?.[1] || '');
  const ps5Stops = gradientStops(ps5Block.match(/background:\s*([^;]+);/)?.[1] || '');

  assert.ok(ps4Color && ps4Stops.length >= 2, 'PS4 badge must define gradient and text color');
  assert.ok(ps5Color && ps5Stops.length >= 2, 'PS5 badge must define gradient and text color');

  // PS4: blue surface (b > r and b > g) with bright white text; contrast >= 4.5
  const [r4, g4, b4] = hexToRgb(ps4Stops[0]);
  assert.ok(b4 > r4 + 100 && b4 > g4 + 40, `PS4 badge must be PlayStation blue, got ${ps4Stops[0]}`);
  assert.ok(luminance(ps4Color) > 0.9, `PS4 badge text must be white/light, got ${ps4Color}`);
  for (const stop of ps4Stops) {
    assert.ok(contrast(ps4Color, stop) >= 4.5, `PS4 badge contrast ${ps4Color} on ${stop} < 4.5`);
  }

  // PS5: white/light surface (luminance > 0.75) with dark text (luminance < 0.05) and dark border; contrast >= 4.5
  for (const stop of ps5Stops) {
    assert.ok(luminance(stop) > 0.75, `PS5 badge surface must be white/light, got ${stop}`);
    assert.ok(contrast(ps5Color, stop) >= 4.5, `PS5 badge contrast ${ps5Color} on ${stop} < 4.5`);
  }
  assert.ok(luminance(ps5Color) < 0.05, `PS5 badge text must be black/dark, got ${ps5Color}`);
  assert.match(ps5Block, /border:\s*1px\s+solid\s+rgba\(/, 'PS5 badge must have subtle dark border for light-theme separation');

  // Sidebar & banner category colors must match and be clearly distinct (not two near-identical blues)
  const sidebarPs4 = sidebarJs.match(/value:\s*'PS4'[^}]*color:\s*'(#[0-9a-fA-F]{6})'/)?.[1];
  const sidebarPs5 = sidebarJs.match(/value:\s*'PS5'[^}]*color:\s*'(#[0-9a-fA-F]{6})'/)?.[1];
  const gridPs4 = gridJs.match(/'PS4':\s*'(#[0-9a-fA-F]{6})'/)?.[1];
  const gridPs5 = gridJs.match(/'PS5':\s*'(#[0-9a-fA-F]{6})'/)?.[1];

  assert.equal(sidebarPs4, gridPs4, 'PS4 sidebar and banner colors must align');
  assert.equal(sidebarPs5, gridPs5, 'PS5 sidebar and banner colors must align');
  assert.notEqual(sidebarPs4, sidebarPs5, 'PS4 and PS5 category colors must be distinct');

  // PS5 category color must be neutral (low chroma, not dark blue) and >= 3:1 large-text readable in all 4 themes
  const [r5, g5, b5] = hexToRgb(sidebarPs5);
  assert.ok(Math.max(r5, g5, b5) - Math.min(r5, g5, b5) <= 40, `PS5 category color should be a neutral tone, got ${sidebarPs5}`);

  const scopes = themeScopes();
  for (const theme of ['dark', 'light', 'gaming', 'gamingLight']) {
    const surface = scopes[theme]['--color-bg-primary'];
    for (const [label, hex] of [['PS4', gridPs4], ['PS5', gridPs5]]) {
      const [r, g, b] = hexToRgb(hex);
      const compositedBg = compositeRgbaOverHex(`rgba(${r}, ${g}, ${b}, 0.12)`, surface);
      const ratio = contrast(hex, compositedBg);
      assert.ok(ratio >= 3.0, `${label} banner color (${hex}) on ${theme} (${compositedBg}) = ${ratio.toFixed(2)} < 3.0`);
    }
  }
});


