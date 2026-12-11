'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

describe('js/utils/sort.js', () => {
  let sort;

  it('loads ES module via dynamic import', async () => {
    sort = await import('../../js/utils/sort.js');
  });

  describe('compareMovie — Year DESC then ID DESC', () => {
    it('sorts by year descending', () => {
      const a = { type: 'Movie', id: '0001', year: 2020 };
      const b = { type: 'Movie', id: '0002', year: 2010 };
      assert.ok(sort.compareMovie(a, b) < 0);
    });

    it('sorts by ID descending when years are equal', () => {
      const a = { type: 'Movie', id: '0001', year: 2020 };
      const b = { type: 'Movie', id: '0005', year: 2020 };
      assert.ok(sort.compareMovie(a, b) > 0);
    });

    it('treats missing year as 0', () => {
      const a = { type: 'Movie', id: '0001', year: null };
      const b = { type: 'Movie', id: '0002', year: 2020 };
      assert.ok(sort.compareMovie(a, b) > 0);
    });
  });

  describe('compareIranian — ID DESC (year ignored)', () => {
    it('sorts by ID descending', () => {
      const a = { type: 'Iranian', id: '0001', year: 2020 };
      const b = { type: 'Iranian', id: '0005', year: 2010 };
      assert.ok(sort.compareIranian(a, b) > 0);
    });

    it('ignores year differences', () => {
      const a = { type: 'Iranian', id: '0001', year: 2020 };
      const b = { type: 'Iranian', id: '0001', year: 2010 };
      assert.equal(sort.compareIranian(a, b), 0);
    });
  });

  describe('compareSeries — alphabetical, ignoring articles', () => {
    it('sorts alphabetically by title', () => {
      const a = { type: 'Series', title: 'Breaking Bad' };
      const b = { type: 'Series', title: 'Dexter' };
      assert.ok(sort.compareSeries(a, b) < 0);
      assert.ok(sort.compareSeries(b, a) > 0);
    });

    it('ignores "The" at the start in both directions', () => {
      const a = { type: 'Series', title: 'The Boys' };
      const b = { type: 'Series', title: 'Better Call Saul' };
      // "boys" vs "better call saul" → boys > better
      assert.ok(sort.compareSeries(a, b) > 0);
      assert.ok(sort.compareSeries(b, a) < 0);
    });

    it('ignores "A" and "An" at the start in both directions', () => {
      const quiet = { type: 'Series', title: 'A Quiet Place' };
      const breaking = { type: 'Series', title: 'Breaking Bad' };
      // "quiet place" vs "breaking bad" → quiet > breaking
      assert.ok(sort.compareSeries(quiet, breaking) > 0);
      assert.ok(sort.compareSeries(breaking, quiet) < 0);

      const edu = { type: 'Series', title: 'An Education' };
      const dark = { type: 'Series', title: 'Dark' };
      // "education" vs "dark" → education > dark
      assert.ok(sort.compareSeries(edu, dark) > 0);
      assert.ok(sort.compareSeries(dark, edu) < 0);
    });

    it('ignores Persian "یک " at the start in both directions (sorts by remainder)', () => {
      // In Persian, 'ر' (rooz) < 'ش' (shab), but unstripped 'ی' (yek) > 'ش'
      const yekRooz = { type: 'Series', title: 'یک روز' };
      const shab = { type: 'Series', title: 'شب' };
      assert.ok(sort.compareSeries(yekRooz, shab) < 0, 'یک روز sorts by روز, which precedes شب');
      assert.ok(sort.compareSeries(shab, yekRooz) > 0, 'reverse direction: شب succeeds یک روز');
    });

    it('ignores Persian "آن " at the start in both directions (sorts by remainder)', () => {
      // In Persian, 'ش' (shab) > 'ب' (baran), but unstripped 'آن' < 'ب'
      const anShab = { type: 'Series', title: 'آن شب' };
      const baran = { type: 'Series', title: 'باران' };
      assert.ok(sort.compareSeries(anShab, baran) > 0, 'آن شب sorts by شب, which succeeds باران');
      assert.ok(sort.compareSeries(baran, anShab) < 0, 'reverse direction: باران precedes آن شب');
    });
  });

  describe('compareMovies — dispatches by type', () => {
    it('uses compareMovie for Movie type', () => {
      const a = { type: 'Movie', id: '0001', year: 2020 };
      const b = { type: 'Movie', id: '0002', year: 2010 };
      assert.ok(sort.compareMovies(a, b) < 0);
    });

    it('uses compareSeries for Series type', () => {
      const a = { type: 'Series', title: 'Alpha' };
      const b = { type: 'Series', title: 'Beta' };
      assert.ok(sort.compareMovies(a, b) < 0);
    });
  });

  describe('compareAllMovies — global year-first ordering without type grouping', () => {
    it('interleaves mixed types globally by production year descending', () => {
      const items = [
        { uid: 's1', type: 'Series', id: null, year: 2023, title: 'The Bear' },
        { uid: 'm1', type: 'Movie', id: '0100', year: 2021, title: 'Dune' },
        { uid: 'i1', type: 'Iranian', id: '0050', year: 2025, title: 'فیلم ایرانی جدید' },
        { uid: 'a1', type: 'Animation', id: '00200', year: 2024, title: 'Inside Out 2' },
        { uid: 's2', type: 'Series', id: null, year: null, title: 'Breaking Bad' }
      ];
      const sorted = [...items].sort(sort.compareAllMovies);
      assert.deepEqual(
        sorted.map(x => x.uid),
        ['i1', 'a1', 's1', 'm1', 's2']
      );
    });

    it('sorts newer year before older year regardless of type priority', () => {
      const newerIranian = { uid: 'i1', type: 'Iranian', id: '0001', year: 2026, title: 'New Iranian' };
      const olderMovie = { uid: 'm1', type: 'Movie', id: '9999', year: 2020, title: 'Old Movie' };
      assert.ok(sort.compareAllMovies(newerIranian, olderMovie) < 0);

      const newerSeries = { uid: 's1', type: 'Series', id: null, year: 2026, title: 'New Series' };
      assert.ok(sort.compareAllMovies(newerSeries, olderMovie) < 0);
    });

    it('orders equal-year ID-bearing items by numeric ID descending across types', () => {
      const mLow = { uid: 'm1', type: 'Movie', id: '0010', year: 2024, title: 'Alpha' };
      const iHigh = { uid: 'i1', type: 'Iranian', id: '0200', year: 2024, title: 'Zeta' };
      const aMid = { uid: 'a1', type: 'Animation', id: '00099', year: 2024, title: 'Beta' };
      const sorted = [mLow, aMid, iHigh].sort(sort.compareAllMovies);
      assert.deepEqual(sorted.map(x => x.uid), ['i1', 'a1', 'm1']);
    });

    it('places equal-year Series without IDs after ID-bearing items and sorts them alphabetically with normalizedSeriesTitle + faCollator', () => {
      const movieSameYear = { uid: 'm1', type: 'Movie', id: '0001', year: 2024, title: 'Zebra' };
      const iranianSameYear = { uid: 'i1', type: 'Iranian', id: '0002', year: 2024, title: 'Beta' };
      const seriesBoys = { uid: 's-boys', type: 'Series', id: null, year: 2024, title: 'The Boys' };
      const seriesBetter = { uid: 's-better', type: 'Series', id: null, year: 2024, title: 'Better Call Saul' };
      const seriesYek = { uid: 's-yek', type: 'Series', id: null, year: 2024, title: 'یک روز' };
      const seriesShab = { uid: 's-shab', type: 'Series', id: null, year: 2024, title: 'شب' };

      const sorted = [seriesBoys, seriesShab, movieSameYear, seriesYek, seriesBetter, iranianSameYear]
        .sort(sort.compareAllMovies);
      assert.deepEqual(
        sorted.map(x => x.uid),
        ['i1', 'm1', 's-yek', 's-shab', 's-better', 's-boys']
      );
    });

    it('uses deterministic raw-title & uid fallback when normalized titles tie without IDs', () => {
      const plain = { uid: 's2', type: 'Series', id: null, year: null, title: 'Boys' };
      const article = { uid: 's1', type: 'Series', id: null, year: null, title: 'The Boys' };
      assert.ok(sort.compareAllMovies(plain, article) < 0);
      assert.ok(sort.compareAllMovies(article, plain) > 0);
      assert.equal(sort.compareAllMovies(plain, plain), 0);
    });

    it('places missing, empty, invalid, and zero years after valid positive years without coercion bugs', () => {
      const validNum = { uid: 'v1', type: 'Movie', id: '0001', year: 1995, title: 'Heat' };
      const validStr = { uid: 'v2', type: 'Movie', id: '0002', year: '2024', title: 'Recent' };
      const missingNull = { uid: 'e1', type: 'Series', id: null, year: null, title: 'Alpha' };
      const missingUndef = { uid: 'e2', type: 'Series', id: null, title: 'Beta' };
      const zeroYear = { uid: 'e3', type: 'Movie', id: '0999', year: 0, title: 'Zero' };
      const emptyStr = { uid: 'e4', type: 'Animation', id: '0500', year: '   ', title: 'Empty' };
      const invalidNan = { uid: 'e5', type: 'Iranian', id: '0700', year: Number.NaN, title: 'NaN' };
      const invalidStr = { uid: 'e6', type: 'Movie', id: '0100', year: 'unknown', title: 'BadStr' };
      const negYear = { uid: 'e7', type: 'Movie', id: '0200', year: -2020, title: 'Neg' };

      const input = [invalidStr, missingUndef, validNum, zeroYear, negYear, invalidNan, emptyStr, validStr, missingNull];
      const sorted = [...input].sort(sort.compareAllMovies);

      // Valid positive years first (2024 then 1995)
      assert.deepEqual(sorted.slice(0, 2).map(x => x.uid), ['v2', 'v1']);
      // All empty/invalid/zero items follow valid years: ID-bearing (DESC) then non-ID Series (alpha)
      assert.deepEqual(sorted.slice(2).map(x => x.uid), ['e3', 'e5', 'e4', 'e7', 'e6', 'e1', 'e2']);
    });

    it('is deterministic, transitive, and never mutates input objects or invents IDs', () => {
      const pool = [
        { uid: '1', type: 'Movie', id: '0010', year: 2022, title: 'Z' },
        { uid: '2', type: 'Iranian', id: '0020', year: 2022, title: 'A' },
        { uid: '3', type: 'Series', id: null, year: 2022, title: 'The Bear' },
        { uid: '4', type: 'Series', id: null, year: 2022, title: 'Atlanta' },
        { uid: '5', type: 'Animation', id: '0005', year: 2025, title: 'Flow' },
        { uid: '6', type: 'Series', id: null, year: null, title: 'Dark' },
        { uid: '7', type: 'Iranian', id: '0099', year: 0, title: 'NoYear' }
      ];
      const snapshot = JSON.stringify(pool);

      const forward = [...pool].sort(sort.compareAllMovies).map(x => x.uid);
      const reversed = [...pool].reverse().sort(sort.compareAllMovies).map(x => x.uid);
      const rotated = [...pool.slice(3), ...pool.slice(0, 3)].sort(sort.compareAllMovies).map(x => x.uid);

      assert.deepEqual(forward, ['5', '2', '1', '4', '3', '7', '6']);
      assert.deepEqual(reversed, forward);
      assert.deepEqual(rotated, forward);
      assert.equal(JSON.stringify(pool), snapshot, 'source objects must not be mutated');

      // Transitivity spot check across all triples
      for (const a of pool) {
        assert.equal(sort.compareAllMovies(a, a), 0);
        for (const b of pool) {
          assert.equal(
            Math.sign(sort.compareAllMovies(a, b)) || 0,
            (-Math.sign(sort.compareAllMovies(b, a))) || 0
          );
          for (const c of pool) {
            if (sort.compareAllMovies(a, b) < 0 && sort.compareAllMovies(b, c) < 0) {
              assert.ok(sort.compareAllMovies(a, c) < 0, `transitivity failed for ${a.uid}, ${b.uid}, ${c.uid}`);
            }
          }
        }
      }
    });
  });

  describe('compareGames — year DESC, then faCollator title ASC, missing/zero at end', () => {
    it('sorts games by valid production year descending', () => {
      const games = [
        { uid: 'game:old', type: 'Game', title: 'Alpha', year: 2018, platforms: ['PS4'] },
        { uid: 'game:new', type: 'Game', title: 'Zelda', year: 2024, platforms: ['PS5'] },
        { uid: 'game:mid', type: 'Game', title: 'Hades', year: 2020, platforms: ['PS4', 'PS5'] }
      ];
      const sorted = [...games].sort(sort.compareGames);
      assert.deepEqual(sorted.map(g => g.uid), ['game:new', 'game:mid', 'game:old']);
    });

    it('sorts equal-year games alphabetically with faCollator (Persian before Latin) without introducing IDs', () => {
      const games = [
        { uid: 'game:z', type: 'Game', title: 'Zelda', year: 2023, platforms: ['PS5'] },
        { uid: 'game:fa2', type: 'Game', title: 'پاسور', year: 2023, platforms: ['PS4'] },
        { uid: 'game:a', type: 'Game', title: 'Alan Wake 2', year: 2023, platforms: ['PS5'] },
        { uid: 'game:fa1', type: 'Game', title: 'آسمان', year: 2023, platforms: ['PS4'] }
      ];
      const sorted = [...games].sort(sort.compareGames);
      assert.deepEqual(sorted.map(g => g.uid), ['game:fa1', 'game:fa2', 'game:a', 'game:z']);
      for (const g of sorted) {
        assert.equal('id' in g, false, 'games must not receive synthetic id fields');
      }
    });

    it('places missing, zero, empty, and invalid game years after valid positive years and sorts them alphabetically', () => {
      const games = [
        { uid: 'game:null', type: 'Game', title: 'Charlie', year: null, platforms: ['PS4'] },
        { uid: 'game:zero', type: 'Game', title: 'Alpha', year: 0, platforms: ['PS5'] },
        { uid: 'game:valid', type: 'Game', title: 'Zeta', year: 2015, platforms: ['PS4'] },
        { uid: 'game:empty', type: 'Game', title: 'Bravo', year: '', platforms: ['PS5'] },
        { uid: 'game:nan', type: 'Game', title: 'Delta', year: Number.NaN, platforms: ['PS4'] }
      ];
      const sorted = [...games].sort(sort.compareGames);
      assert.deepEqual(
        sorted.map(g => g.uid),
        ['game:valid', 'game:zero', 'game:empty', 'game:null', 'game:nan']
      );
    });

    it('uses normalized title & deterministic fallback for equal-year collator ties', () => {
      const a = { uid: 'game:boys', type: 'Game', title: 'Boys', year: 2022, platforms: ['PS5'] };
      const b = { uid: 'game:the-boys', type: 'Game', title: 'The Boys', year: 2022, platforms: ['PS5'] };
      const zwnj1 = { uid: 'game:z1', type: 'Game', title: 'می‌خواهم', year: 2022, platforms: ['PS4'] };
      const zwnj2 = { uid: 'game:z2', type: 'Game', title: 'میخواهم', year: 2022, platforms: ['PS4'] };
      assert.ok(sort.compareGames(a, b) < 0);
      assert.ok(sort.compareGames(zwnj1, zwnj2) !== 0);
      assert.equal(Math.sign(sort.compareGames(zwnj1, zwnj2)), -Math.sign(sort.compareGames(zwnj2, zwnj1)));
    });
  });

  describe('sortMovies', () => {
    it('sorts an array in-place using category-specific compareMovies', () => {
      const arr = [
        { type: 'Series', title: 'Dexter' },
        { type: 'Movie', id: '0001', year: 2020 },
        { type: 'Movie', id: '0002', year: 2010 },
        { type: 'Series', title: 'Alpha' },
      ];
      sort.sortMovies(arr);
      assert.equal(arr[0].type, 'Movie');
      assert.equal(arr[0].year, 2020);
      assert.equal(arr[1].type, 'Movie');
      assert.equal(arr[1].year, 2010);
      assert.equal(arr[2].type, 'Series');
      assert.equal(arr[2].title, 'Alpha');
      assert.equal(arr[3].type, 'Series');
      assert.equal(arr[3].title, 'Dexter');
    });
  });

  describe('numericId', () => {
    it('parses "00452" to 452', () => assert.equal(sort.numericId('00452'), 452));
    it('parses "9821" to 9821', () => assert.equal(sort.numericId('9821'), 9821));
    it('returns -1 for null', () => assert.equal(sort.numericId(null), -1));
    it('returns -1 for undefined', () => assert.equal(sort.numericId(undefined), -1));
    it('returns -1 for non-numeric', () => assert.equal(sort.numericId('abc'), -1));
  });

  describe('normalizedSeriesTitle', () => {
    it('lowercases', () => assert.equal(sort.normalizedSeriesTitle('Breaking Bad'), 'breaking bad'));
    it('strips "The"', () => assert.equal(sort.normalizedSeriesTitle('The Boys'), 'boys'));
    it('strips "A"', () => assert.equal(sort.normalizedSeriesTitle('A Quiet Place'), 'quiet place'));
    it('strips "An"', () => assert.equal(sort.normalizedSeriesTitle('An Education'), 'education'));
    it('strips Persian "یک "', () => assert.equal(sort.normalizedSeriesTitle('یک روز خوب'), 'روز خوب'));
    it('strips Persian "آن "', () => assert.equal(sort.normalizedSeriesTitle('آن مرد آمد'), 'مرد آمد'));
    it('returns empty string for null', () => assert.equal(sort.normalizedSeriesTitle(null), ''));
  });

  describe('normalizedYear', () => {
    it('keeps valid positive numeric years and numeric strings', () => {
      assert.equal(sort.normalizedYear(2026), 2026);
      assert.equal(sort.normalizedYear(' 2024 '), 2024);
    });

    it('normalizes missing, empty, zero, negative, and invalid values to 0', () => {
      for (const bad of [null, undefined, '', '   ', 0, '0', -2020, Number.NaN, Infinity, '2024abc', true, {}]) {
        assert.equal(sort.normalizedYear(bad), 0);
      }
    });
  });

  describe('D3 — shared fa collator', () => {
    it('faCollator is Intl.Collator("fa", {numeric:true, sensitivity:"base"})', () => {
      assert.ok(sort.faCollator instanceof Intl.Collator);
      const o = sort.faCollator.resolvedOptions();
      assert.equal(o.locale, 'fa');
      assert.equal(o.numeric, true);
      assert.equal(o.sensitivity, 'base');
    });

    it('numeric option: "Movie 2" < "Movie 10"', () => {
      assert.ok(sort.faCollator.compare('Movie 2', 'Movie 10') < 0);
    });

    it('case-insensitive (base sensitivity): breaking ≡ Breaking', () => {
      assert.equal(sort.faCollator.compare('breaking', 'Breaking'), 0);
    });

    it('Persian titles compare in Persian alphabetical order (الفبا)', () => {
      const sorted = ['پدر', 'برادر', 'آسمان', 'اسب', 'یک']
        .sort((a, b) => sort.faCollator.compare(a, b));
      assert.deepEqual(sorted, ['آسمان', 'اسب', 'برادر', 'پدر', 'یک']);
    });

    it('mixed Persian/Latin: Persian titles order before Latin under fa', () => {
      const sorted = ['Zebra', 'کمدی', 'abc', 'اسب']
        .sort((a, b) => sort.faCollator.compare(a, b));
      assert.deepEqual(sorted, ['اسب', 'کمدی', 'abc', 'Zebra']);
    });

    it('ZWNJ title equals its no-ZWNJ variant (compare === 0)', () => {
      assert.equal(sort.faCollator.compare('می‌خواهم', 'میخواهم'), 0);
    });
  });

  describe('D3 — compareSeries uses the fa collator (I11 rule unchanged)', () => {
    it('Persian Series titles sort alphabetically', () => {
      const a = { type: 'Series', title: 'برادر' };
      const b = { type: 'Series', title: 'پدر' };
      assert.ok(sort.compareSeries(a, b) < 0); // ب before پ
    });

    it('mixed Persian/Latin Series: Persian before Latin', () => {
      const a = { type: 'Series', title: 'کلاه‌قرمزی' };
      const b = { type: 'Series', title: 'Zebra' };
      assert.ok(sort.compareSeries(a, b) < 0);
    });

    it('ZWNJ variants of the same Series title compare equal', () => {
      const a = { type: 'Series', title: 'می‌خواهم' };
      const b = { type: 'Series', title: 'میخواهم' };
      assert.equal(sort.compareSeries(a, b), 0);
    });

    it('article stripping still applies (I11 unchanged)', () => {
      const a = { type: 'Series', title: 'The Boys' };
      const b = { type: 'Series', title: 'Better Call Saul' };
      assert.ok(sort.compareSeries(a, b) > 0); // "boys" > "better"
    });

    it('Latin ordering unchanged vs the old en comparator', () => {
      assert.ok(sort.compareSeries({ type: 'Series', title: 'Breaking Bad' },
        { type: 'Series', title: 'Dexter' }) < 0);
    });
  });

  describe('D3 — fallback comparator uses the fa collator', () => {
    it('unknown type: equal years fall back to fa title order', () => {
      const a = { type: 'Game', year: 2020, title: 'اسب' };
      const b = { type: 'Game', year: 2020, title: 'Zebra' };
      assert.ok(sort.compareMovies(a, b) < 0); // Persian before Latin under fa
    });
  });

  describe('Store — global catalog, category isolation, Games, search tie-breaks, and dynamic additions', () => {
    function makeMockStorage() {
      const map = new Map();
      return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        clear: () => map.clear()
      };
    }

    async function withStoreEnv(catalogRef, gamesRef, fn) {
      const { Store } = await import('../../js/store.js');
      const { applyConfig } = await import('../../js/config.js');
      const { default: syncClient } = await import('../../js/realtime/sync-client.js');

      const origFetch = globalThis.fetch;
      const origLocalStorage = globalThis.localStorage;
      const origSend = syncClient.send;

      applyConfig({
        mediaTypes: ['Movie', 'Series', 'Animation', 'Iranian'],
        typeLabels: { Movie: 'فیلم', Series: 'سریال', Animation: 'انیمیشن', Iranian: 'ایرانی', Game: 'بازی' }
      });
      globalThis.localStorage = makeMockStorage();
      syncClient.send = () => {};
      globalThis.fetch = async (url) => {
        if (url === '/api/movies') {
          return { ok: true, text: async () => JSON.stringify({ movies: catalogRef.current }) };
        }
        if (url === '/api/games') {
          return { ok: true, json: async () => ({ games: gamesRef.current }) };
        }
        return { ok: false, status: 404 };
      };

      const s = new Store();
      try {
        await fn(s);
      } finally {
        s._clearGamesRetry();
        globalThis.fetch = origFetch;
        globalThis.localStorage = origLocalStorage;
        syncClient.send = origSend;
      }
    }

    it('sorts All catalog globally by year DESC, keeps category views intact, and positions newly added items by year', async () => {
      const catalogRef = {
        current: [
          { uid: 'm-old', id: '0010', title: 'Alpha', year: 2015, genres: ['Action'], type: 'Movie' },
          { uid: 'i-new', id: '0005', title: 'Iranian High Year', year: 2025, genres: [], type: 'Iranian' },
          { uid: 'i-old-high-id', id: '0900', title: 'Iranian High ID', year: 2012, genres: [], type: 'Iranian' },
          { uid: 'a-2024', id: '0200', title: 'Anim 2024', year: 2024, genres: [], type: 'Animation' },
          { uid: 's-alpha', id: null, title: 'Alpha Series', year: null, genres: [], type: 'Series' },
          { uid: 's-the-boys', id: null, title: 'The Boys', year: 2024, genres: [], type: 'Series' }
        ]
      };
      const gamesRef = { current: [] };

      await withStoreEnv(catalogRef, gamesRef, async (s) => {
        await s.loadCatalog();

        // All catalog: global year DESC (2025 Iranian -> 2024 Anim (ID 200) -> 2024 Series -> 2015 Movie -> 2012 Iranian -> null Series)
        assert.deepEqual(
          s.getFilteredMovies().map(x => x.uid),
          ['i-new', 'a-2024', 's-the-boys', 'm-old', 'i-old-high-id', 's-alpha']
        );

        // Selecting an item keeps selection state intact across reloads & category switches
        s.select('i-new');
        assert.equal(s.isSelected('i-new'), true);

        // Category view: Iranian preserves ID DESC (ignoring year)
        s.selectCategory('Iranian');
        assert.deepEqual(
          s.getFilteredMovies().map(x => x.uid),
          ['i-old-high-id', 'i-new']
        );

        // Adding new Animation (2026) and new Movie (2010): 2026 goes to top, 2010 stays below newer items
        s.clearCategory();
        catalogRef.current = [
          ...catalogRef.current,
          { uid: 'm-older-add', id: '9999', title: 'Added Old Movie', year: 2010, genres: ['Action'], type: 'Movie' },
          { uid: 'a-newest-add', id: '0001', title: 'Added New Anim', year: 2026, genres: [], type: 'Animation' }
        ];
        await s.loadCatalog();
        assert.deepEqual(
          s.getFilteredMovies().map(x => x.uid),
          ['a-newest-add', 'i-new', 'a-2024', 's-the-boys', 'm-old', 'i-old-high-id', 'm-older-add', 's-alpha']
        );
        assert.equal(s.isSelected('i-new'), true);

        // Search in All catalog: exact ID beats prefix beats contains; equal ranks use compareAllMovies
        s.setSearch('2024');
        assert.deepEqual(
          s.getFilteredMovies().map(x => x.uid),
          ['a-2024', 's-the-boys']
        );

        // Category search in Iranian keeps ID DESC ignoring year
        s.setSearch('');
        s.selectCategory('Iranian');
        s.setSearch('Iranian');
        assert.deepEqual(
          s.getFilteredMovies().map(x => x.uid),
          ['i-old-high-id', 'i-new']
        );
      });
    });

    it('sorts Games by year DESC then title ASC, preserves PS4/PS5 shared labels, and positions newly added games', async () => {
      const catalogRef = { current: [] };
      const gamesRef = {
        current: [
          { uid: 'game:gow', title: 'God of War', year: 2018, platforms: ['PS4', 'PS5'], type: 'Game' },
          { uid: 'game:spider2', title: 'Spider-Man 2', year: null, platforms: ['PS5'], type: 'Game' },
          { uid: 'game:elden', title: 'Elden Ring', year: 2022, platforms: ['PS4', 'PS5'], type: 'Game' },
          { uid: 'game:zero', title: 'Alan Wake', year: 0, platforms: ['PS4'], type: 'Game' }
        ]
      };

      await withStoreEnv(catalogRef, gamesRef, async (s) => {
        await s.setMediaMode('games');

        assert.deepEqual(
          s.getFilteredMovies().map(g => g.uid),
          ['game:elden', 'game:gow', 'game:zero', 'game:spider2']
        );

        // Shared PS4/PS5 game appears in both platform filters while keeping year-first sorting
        s.selectCategory('PS4');
        assert.deepEqual(
          s.getFilteredMovies().map(g => g.uid),
          ['game:elden', 'game:gow', 'game:zero']
        );
        assert.deepEqual(s.getFilteredMovies()[0].platforms, ['PS4', 'PS5']);

        s.selectCategory('PS5');
        assert.deepEqual(
          s.getFilteredMovies().map(g => g.uid),
          ['game:elden', 'game:gow', 'game:spider2']
        );

        // Selecting a game keeps selection state; adding a new 2024 game places it first, old 2005 stays below newer
        s.clearCategory();
        s.select('game:gow');
        gamesRef.current = [
          ...gamesRef.current,
          { uid: 'game:hl2', title: 'Half-Life 2', year: 2005, platforms: ['PS4'], type: 'Game' },
          { uid: 'game:astro', title: 'Astro Bot', year: 2024, platforms: ['PS5'], type: 'Game' }
        ];
        await s.fetchGames();
        assert.deepEqual(
          s.getFilteredMovies().map(g => g.uid),
          ['game:astro', 'game:elden', 'game:gow', 'game:hl2', 'game:zero', 'game:spider2']
        );
        assert.equal(s.isSelected('game:gow'), true);

        // Search in Games: relevance primary, equal rank uses compareGames (year DESC -> title ASC)
        s.setSearch('PS5');
        assert.deepEqual(
          s.getFilteredMovies().map(g => g.uid),
          ['game:astro', 'game:elden', 'game:gow', 'game:spider2']
        );
      });
    });
  });
});
