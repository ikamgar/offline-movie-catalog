'use strict';
/**
 * Unit tests for print receipts:
 * - js/utils/helpers.js: classifyPrintMedia, getSelectionPrintTitle, getOrderPrintCountLabel
 * - js/store.js: store.printSelectedIds() and store.printOrder(order)
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

function createFakeElement(tagName) {
  const el = {
    tagName: String(tagName).toUpperCase(),
    className: '',
    textContent: '',
    children: [],
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    get allText() {
      if (this.children.length === 0) return this.textContent;
      return this.children.map((c) => c.allText).join('');
    },
    findByClass(cls) {
      const matches = [];
      const walk = (node) => {
        const list = String(node.className || '').split(/\s+/).filter(Boolean);
        if (list.includes(cls)) matches.push(node);
        for (const c of node.children) walk(c);
      };
      walk(this);
      return matches;
    },
    findByTag(tag) {
      const target = String(tag).toUpperCase();
      const matches = [];
      const walk = (node) => {
        if (node.tagName === target) matches.push(node);
        for (const c of node.children) walk(c);
      };
      walk(this);
      return matches;
    }
  };
  return el;
}

function createFakePopup() {
  const writes = [];
  const body = createFakeElement('body');
  const doc = {
    title: '',
    body,
    writes,
    opened: false,
    closed: false,
    open() { this.opened = true; },
    write(chunk) { this.writes.push(String(chunk)); },
    close() { this.closed = true; },
    createElement(tag) { return createFakeElement(tag); }
  };
  return { document: doc };
}

describe('Print receipts — helpers & Store.printSelectedIds / Store.printOrder', () => {
  let helpers;
  let Store;
  let origWindow;
  let origDocument;

  before(async () => {
    helpers = await import('../../js/utils/helpers.js');
    ({ Store } = await import('../../js/store.js'));
    origWindow = globalThis.window;
    origDocument = globalThis.document;
  });

  after(() => {
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
    if (origDocument === undefined) delete globalThis.document;
    else globalThis.document = origDocument;
  });

  function withFakePopup(fn) {
    const popup = createFakePopup();
    globalThis.window = {
      open: () => popup
    };
    globalThis.document = {
      baseURI: 'http://localhost:3000/'
    };
    fn(popup.document);
    return popup.document;
  }

  describe('helpers — classifyPrintMedia / getSelectionPrintTitle / getOrderPrintCountLabel', () => {
    const movie = { uid: '0001', id: '0001', title: 'Heat', type: 'Movie' };
    const series = { uid: 'series:dark', id: null, title: 'Dark', type: 'Series' };
    const game1 = { uid: 'game:god of war', title: 'God of War', type: 'Game', platforms: ['PS5'] };
    const game2 = { uid: 'game:elden ring', title: 'Elden Ring', type: 'Game', platforms: ['PS4', 'PS5'] };

    it('selection title matches games, movies, mixed, and fallback mediaMode', () => {
      assert.equal(helpers.getSelectionPrintTitle([game1, game2], 'games'), 'بازی‌های انتخاب شده (2)');
      assert.equal(helpers.getSelectionPrintTitle([game1], 'movies'), 'بازی‌های انتخاب شده (1)');
      assert.equal(helpers.getSelectionPrintTitle([movie, series], 'movies'), 'فیلم‌های انتخاب شده (2)');
      assert.equal(helpers.getSelectionPrintTitle([movie], 'games'), 'فیلم‌های انتخاب شده (1)');
      assert.equal(helpers.getSelectionPrintTitle([movie, game1], 'movies'), 'موارد انتخاب شده (2)');
      assert.equal(helpers.getSelectionPrintTitle([movie, game1], 'games'), 'موارد انتخاب شده (2)');
      assert.equal(helpers.getSelectionPrintTitle([], 'games'), 'بازی‌های انتخاب شده (0)');
      assert.equal(helpers.getSelectionPrintTitle([], 'movies'), 'فیلم‌های انتخاب شده (0)');
      assert.equal(helpers.getSelectionPrintTitle([], null), 'موارد انتخاب شده (0)');
      assert.equal(helpers.getSelectionPrintTitle([{ title: 'Unknown' }], null), 'موارد انتخاب شده (1)');
    });

    it('order count label matches games, movies, and mixed/empty items', () => {
      assert.equal(helpers.getOrderPrintCountLabel([game1, game2]), 'تعداد بازی: 2');
      assert.equal(helpers.getOrderPrintCountLabel([movie, series]), 'تعداد فیلم: 2');
      assert.equal(helpers.getOrderPrintCountLabel([movie, game1]), 'تعداد موارد: 2');
      assert.equal(helpers.getOrderPrintCountLabel([]), 'تعداد موارد: 0');
      assert.equal(helpers.getOrderPrintCountLabel([{ title: 'Unknown' }]), 'تعداد موارد: 1');
    });
  });

  describe('Store.printSelectedIds()', () => {
    const movie1 = { uid: '0001', id: '0001', title: 'Heat', type: 'Movie' };
    const movie2 = { uid: 'series:dark', id: null, title: 'Dark', type: 'Series' };
    const game1 = { uid: 'game:god of war', title: 'God of War', type: 'Game', platforms: ['PS5'] };
    const game2 = { uid: 'game:spider-man', title: 'Spider-Man 2', type: 'Game', platforms: ['PS5'] };

    function makeStore({ mediaMode = 'movies', selected = [] } = {}) {
      const s = new Store();
      s._state.mediaMode = mediaMode;
      s._state.movies = [movie1, movie2];
      s._state.games = [game1, game2];
      s._moviesLoaded = true;
      s._gamesLoaded = true;
      for (const item of selected) {
        s._selectedUids.add(item.uid);
      }
      return s;
    }

    it('uses games header and document title when games are selected', () => {
      const s = makeStore({ mediaMode: 'games', selected: [game1, game2] });
      const doc = withFakePopup(() => s.printSelectedIds());
      assert.equal(doc.title, 'بازی‌های انتخاب شده (2)');
      const h1 = doc.body.findByTag('h1')[0];
      assert.ok(h1, 'h1 must be rendered');
      assert.equal(h1.textContent, 'بازی‌های انتخاب شده (2)');
      const pre = doc.body.findByTag('pre')[0];
      assert.equal(pre.textContent, 'God of War\nSpider-Man 2');
    });

    it('keeps movie header and document title unchanged for movies', () => {
      const s = makeStore({ mediaMode: 'movies', selected: [movie1, movie2] });
      const doc = withFakePopup(() => s.printSelectedIds());
      assert.equal(doc.title, 'فیلم‌های انتخاب شده (2)');
      const h1 = doc.body.findByTag('h1')[0];
      assert.equal(h1.textContent, 'فیلم‌های انتخاب شده (2)');
      const pre = doc.body.findByTag('pre')[0];
      assert.equal(pre.textContent, '0001 - Heat\nDark');
    });

    it('falls back to neutral موارد انتخاب شده for mixed movie+game selection', () => {
      const s = makeStore({ mediaMode: 'movies', selected: [movie1, game1] });
      const doc = withFakePopup(() => s.printSelectedIds());
      assert.equal(doc.title, 'موارد انتخاب شده (2)');
      const h1 = doc.body.findByTag('h1')[0];
      assert.equal(h1.textContent, 'موارد انتخاب شده (2)');
    });
  });

  describe('Store.printOrder(order)', () => {
    const movie1 = { uid: '0001', id: '0001', title: 'Heat', year: 1995, type: 'Movie' };
    const game1 = { uid: 'game:god of war', title: 'God of War', year: null, type: 'Game', platforms: ['PS5'] };
    const game2 = { uid: 'game:elden ring', title: 'Elden Ring', year: null, type: 'Game', platforms: ['PS4', 'PS5'] };

    it('renders prominent customer name and multi-line note block via textContent and keeps table/big IDs intact', () => {
      const s = new Store();
      const order = {
        id: 'order-0042',
        number: 42,
        createdAt: '2026-12-14T10:30:00.000Z',
        customerName: 'علی رضایی <script>alert(1)</script>',
        note: 'PS5 اسلیم سفید\nهمراه با ۲ دسته — <b>تحویل عصر</b>',
        movies: [movie1]
      };
      const doc = withFakePopup(() => s.printOrder(order));
      const htmlHead = doc.writes.join('');

      assert.equal(doc.title, 'سفارش 42');
      // Header, customer box, info line, table in exact visual order
      assert.equal(doc.body.children[0].className, 'order-print-head');
      assert.equal(doc.body.children[1].className, 'order-print-customer-box');
      assert.equal(doc.body.children[2].className, 'order-print-info');
      assert.equal(doc.body.children[3].className, 'order-print-table');

      const box = doc.body.findByClass('order-print-customer-box')[0];
      const nameLine = box.findByClass('order-print-customer-name')[0];
      const noteLine = box.findByClass('order-print-note')[0];
      assert.ok(nameLine, 'customer name must be on its own line');
      assert.ok(noteLine, 'note must be on its own line');
      assert.equal(nameLine.allText, 'نام مشتری: علی رضایی <script>alert(1)</script>');
      assert.equal(noteLine.allText, 'توضیحات: PS5 اسلیم سفید\nهمراه با ۲ دسته — <b>تحویل عصر</b>');
      // Escaped strictly via textContent — no injected script/b elements inside customer box
      assert.equal(box.findByTag('script').length, 0);
      assert.equal(box.findByTag('b').length, 0);
      assert.equal(htmlHead.includes('<script>alert(1)</script>'), false);
      // Prominent typography + preserved line breaks in stylesheet
      assert.ok(htmlHead.includes('.order-print-customer-name{font-size:18px;font-weight:700'), 'customer name must be larger/bolder than 14px info line');
      assert.ok(htmlHead.includes('.order-print-note{font-size:17px;font-weight:700'), 'note must be larger/bolder than 14px info line');
      assert.ok(htmlHead.includes('white-space:pre-wrap'), 'note must preserve line breaks');

      const info = doc.body.findByClass('order-print-info')[0];
      assert.equal(info.textContent, 'تعداد فیلم: 1');

      const bigId = doc.body.findByClass('order-print-id')[0];
      assert.equal(bigId.textContent, '0001');
      assert.ok(htmlHead.includes('.order-print-table .order-print-id{font-size:26px;font-weight:bold'));
    });

    it('shows customer block when only name or only note is present, and omits block when both are empty', () => {
      const s = new Store();

      const onlyNameDoc = withFakePopup(() => s.printOrder({
        number: 10, createdAt: '2026-12-14T10:00:00.000Z', customerName: 'مهدی', note: '   ', movies: [movie1]
      }));
      assert.equal(onlyNameDoc.body.findByClass('order-print-customer-box').length, 1);
      assert.equal(onlyNameDoc.body.findByClass('order-print-customer-name').length, 1);
      assert.equal(onlyNameDoc.body.findByClass('order-print-note').length, 0);

      const onlyNoteDoc = withFakePopup(() => s.printOrder({
        number: 11, createdAt: '2026-12-14T10:00:00.000Z', customerName: '', note: 'دسته مشکی', movies: [movie1]
      }));
      assert.equal(onlyNoteDoc.body.findByClass('order-print-customer-box').length, 1);
      assert.equal(onlyNoteDoc.body.findByClass('order-print-customer-name').length, 0);
      assert.equal(onlyNoteDoc.body.findByClass('order-print-note').length, 1);

      const emptyDoc = withFakePopup(() => s.printOrder({
        number: 12, createdAt: '2026-12-14T10:00:00.000Z', customerName: '', note: '  ', movies: [movie1]
      }));
      assert.equal(emptyDoc.body.findByClass('order-print-customer-box').length, 0, 'customer box must be omitted when both name and note are empty');
    });

    it('uses تعداد بازی for game-only orders and تعداد موارد for mixed orders', () => {
      const s = new Store();

      const gamesDoc = withFakePopup(() => s.printOrder({
        number: 50,
        createdAt: '2026-12-14T12:00:00.000Z',
        customerName: 'رضا',
        note: 'PS4 Fat',
        movies: [game1, game2]
      }));
      const gamesInfo = gamesDoc.body.findByClass('order-print-info')[0];
      assert.equal(gamesInfo.textContent, 'تعداد بازی: 2');

      const mixedDoc = withFakePopup(() => s.printOrder({
        number: 51,
        createdAt: '2026-12-14T12:00:00.000Z',
        customerName: '',
        note: '',
        movies: [movie1, game1]
      }));
      const mixedInfo = mixedDoc.body.findByClass('order-print-info')[0];
      assert.equal(mixedInfo.textContent, 'تعداد موارد: 2');
    });
  });
});
