'use strict';
/**
 * P6a E1 — edit modal: genre editing (Movie only), poster input,
 * confirm-before-PUT on genre removal, inline Persian errors mapped
 * by structured error code (Q6), not by parsing Persian text.
 *
 * Runs against the REAL app served by the ui-stub.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

let chromium;
try { chromium = require('playwright').chromium; } catch {}
const { startUIStub } = require('../helpers/ui-stub');
const skipIfNoBrowser = () => chromium ? false : { skip: 'Playwright browsers not installed' };

const catalog = [
  { uid: '0001', id: '0001', title: 'Heat', year: 1995, genres: ['Action', 'Drama'], type: 'Movie', poster: '/api/poster/0001', imdbRating: null, plotSummary: null },
  { uid: '0002', id: '0002', title: 'Inception', year: 2010, genres: ['Comedy'], type: 'Movie', poster: '/api/poster/0002', imdbRating: null, plotSummary: null },
  { uid: 'series:breaking bad', id: null, title: 'Breaking Bad', year: null, genres: [], type: 'Series', poster: '/api/poster/missing', imdbRating: null, plotSummary: null },
  { uid: '0101', id: '0101', title: 'Interstellar', year: 2014, genres: ['Action', 'علمی تخیلی'], type: 'Movie', poster: '/api/poster/0101', imdbRating: 8.7, plotSummary: 'Space exploration' },
  { uid: '0102', id: '0102', title: 'Spirited Away', year: 2001, genres: [], type: 'Animation', poster: '/api/poster/0102', imdbRating: 8.6, plotSummary: null },
  { uid: '0103', id: '0103', title: 'A Separation', year: 2011, genres: [], type: 'Iranian', poster: '/api/poster/0103', imdbRating: 8.3, plotSummary: null }
];

const gamesCatalog = [
  { uid: 'game:elden ring', id: null, title: 'Elden Ring', year: null, genres: [], platforms: ['PS4', 'PS5'], type: 'Game', poster: '/api/poster/game:elden%20ring', imdbRating: null, plotSummary: null }
];

describe('P6a E1 - edit modal genres/poster/inline errors', { skip: skipIfNoBrowser() }, () => {
  let browser, stub, page;

  before(async () => {
    browser = await chromium.launch();
    stub = await startUIStub([...catalog], { games: [...gamesCatalog] });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.goto(`http://localhost:${stub.port}/`);
    await page.waitForFunction(() => document.querySelectorAll('movie-card').length >= 3);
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

  async function openEdit(title) {
    await page.evaluate((t) => {
      const card = Array.from(document.querySelectorAll('movie-card'))
        .find(c => (c.textContent || '').includes(t));
      if (!card) throw new Error('card not found: ' + t);
      card.querySelector('[data-action="edit"]').click();
    }, title);
    await page.waitForSelector('edit-modal:not(.hidden) #editForm', { timeout: 5000 });
  }

  async function openEditByItem(item) {
    await page.evaluate((m) => {
      const confirm = document.querySelector('confirm-modal');
      if (confirm && confirm.classList.contains('open')) confirm.close();
      document.getElementById('editModal').show(m);
    }, item);
    await page.waitForSelector('edit-modal:not(.hidden) #editForm', { timeout: 5000 });
  }

  async function closeEdit() {
    await page.evaluate(() => {
      const confirm = document.querySelector('confirm-modal');
      if (confirm && confirm.classList.contains('open')) confirm.close();
    });
    const open = await page.evaluate(() =>
      !document.querySelector('edit-modal').classList.contains('hidden'));
    if (!open) return;
    await page.click('#editCancelBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
  }

  const puts = () => stub.requests.filter(r => r.method === 'PUT');

  it('renders genre checkboxes + poster input for a Movie; no genre section for Series', async () => {
    await openEdit('Heat');
    const s = await page.evaluate(() => {
      const boxes = Array.from(document.querySelectorAll('#editGenres input[type="checkbox"]'));
      return {
        count: boxes.length,
        checked: boxes.filter(b => b.checked).map(b => b.value),
        poster: !!document.querySelector('#editPosterInput'),
        posterErr: !!document.querySelector('#editPosterError'),
        formErr: !!document.querySelector('#editFormError')
      };
    });
    assert.ok(s.count >= 2, `store genres must render as checkboxes, got ${s.count}`);
    assert.deepEqual([...s.checked].sort(), ['Action', 'Drama'],
      'current movie genres must be pre-checked');
    assert.ok(s.poster, 'poster file input must exist for a Movie');
    assert.ok(s.posterErr, 'poster inline error slot must exist');
    assert.ok(s.formErr, 'form-level inline error slot must exist');
    await closeEdit();

    await openEdit('Breaking Bad');
    const series = await page.evaluate(() => ({
      genres: !!document.querySelector('#editGenres'),
      poster: !!document.querySelector('#editPosterInput')
    }));
    assert.equal(series.genres, false, 'Series must not render the genre section');
    assert.ok(series.poster, 'poster replace must be offered for Series too');
    await closeEdit();
  });

  it('removing a genre: one confirm naming it, no PUT before confirm, exact patch after', async () => {
    await openEdit('Heat');
    await page.click('#editGenres input[value="Drama"]');
    await page.click('#editSaveBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    const msg = await page.textContent('#confirmMessage');
    assert.ok(msg.includes('Drama'), `confirm must name the removed genre: ${msg}`);
    assert.equal(puts().length, 0, 'no PUT may fire before the confirm');

    await page.click('#confirmBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
    const p = puts();
    assert.equal(p.length, 1, `exactly one PUT expected: ${JSON.stringify(p)}`);
    assert.deepEqual([...p[0].patch.genres].sort(), ['Action'],
      `patch must keep only remaining genres: ${JSON.stringify(p[0].patch.genres)}`);
  });

  it('adding a genre: checked value included in the PUT patch', async () => {
    await openEdit('Inception');
    await page.click('#editGenres input[value="Action"]');
    await page.click('#editSaveBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    await page.click('#confirmBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
    const p = puts();
    const last = p[p.length - 1];
    assert.deepEqual([...last.patch.genres].sort(), ['Action', 'Comedy'],
      `patch must include the added genre: ${JSON.stringify(last.patch.genres)}`);
  });

  it('server 409 ID_TAKEN maps to the inline ID field error; modal stays open', async () => {
    stub.failState.current = {
      status: 409, code: 'ID_TAKEN', error: 'شناسه 9999 قبلاً استفاده شده است'
    };
    try {
      await openEdit('Heat');
      await page.fill('#editId', '9999');
      await page.click('#editSaveBtn');
      await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
      await page.click('#confirmBtn');
      await page.waitForFunction(() => {
        const e = document.querySelector('#editIdError');
        return e && !e.hidden && e.textContent.includes('شناسه 9999 قبلاً استفاده شده است');
      }, null, { timeout: 5000 });
      const stillOpen = await page.evaluate(() =>
        !document.querySelector('edit-modal').classList.contains('hidden'));
      assert.ok(stillOpen, 'modal must stay open after a server error');
    } finally {
      stub.failState.current = null;
      await closeEdit();
    }
  });

  it('unmapped server error code shows the form-level inline alert with the Persian text', async () => {
    stub.failState.current = { status: 400, code: 'WEIRD_INTERNAL', error: 'خطای داخلی سرور' };
    try {
      await openEdit('Heat');
      await page.click('#editSaveBtn');
      await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
      await page.click('#confirmBtn');
      await page.waitForFunction(() => {
        const e = document.querySelector('#editFormError');
        return e && !e.hidden && e.textContent.includes('خطای داخلی سرور');
      }, null, { timeout: 5000 });
      const stillOpen = await page.evaluate(() =>
        !document.querySelector('edit-modal').classList.contains('hidden'));
      assert.ok(stillOpen, 'modal must stay open after a server error');
    } finally {
      stub.failState.current = null;
      await closeEdit();
    }
  });

  it('empty title: inline field error before any confirm or PUT', async () => {
    await openEdit('Heat');
    await page.fill('#editTitle', '');
    const before = puts().length;
    await page.click('#editSaveBtn');
    await page.waitForFunction(() => {
      const e = document.querySelector('#editTitleError');
      return e && !e.hidden && e.textContent.trim().length > 0;
    }, null, { timeout: 5000 });
    const confirmOpen = await page.evaluate(() =>
      document.querySelector('confirm-modal').classList.contains('open'));
    assert.ok(!confirmOpen, 'client validation must run before the confirm dialog');
    assert.equal(puts().length, before, 'no PUT may fire when client validation fails');
    await closeEdit();
  });

  // ─── P6b E3 — soft delete from the edit modal (second-click, Q1) ────────

  const deletes = () => stub.requests.filter(r => r.method === 'DELETE');

  it('P6b E3: server delete failure shows the Persian error toast and keeps the modal open', async () => {
    stub.failState.current = { status: 500, code: 'DELETE_FAILED', error: 'حذف فیلم ناموفق بود: simulated' };
    const before = deletes().length;
    try {
      await openEdit('Inception');
      const hasDelete = await page.evaluate(() => !!document.querySelector('#editDeleteBtn'));
      assert.ok(hasDelete, 'حذف فیلم button exists for a Movie');

      await page.click('#editDeleteBtn');
      await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
      await page.click('#confirmBtn');
      await page.waitForFunction(() => {
        const toasts = Array.from(document.querySelectorAll('.toast'));
        return toasts.some(t => (t.textContent || '').includes('حذف فیلم ناموفق بود'));
      }, null, { timeout: 5000 });

      const stillOpen = await page.evaluate(() =>
        !document.querySelector('edit-modal').classList.contains('hidden'));
      assert.ok(stillOpen, 'modal must stay open after a failed delete');
      assert.equal(deletes().length, before + 1, 'DELETE was attempted once');
      const inCatalog = await page.evaluate(() =>
        Array.from(document.querySelectorAll('movie-card'))
          .some(c => (c.textContent || '').includes('Inception')));
      assert.ok(inCatalog, 'movie must remain in the catalog after a failed delete');
    } finally {
      stub.failState.current = null;
      await closeEdit();
    }
  });

  it('P6b E3: delete fires no DELETE before the confirm; second click sends exactly one; card disappears', async () => {
    const before = deletes().length;
    await openEdit('Heat');
    await page.click('#editDeleteBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    const msg = await page.textContent('#confirmMessage');
    assert.ok(msg.includes('Heat'), `confirm must name the title being deleted: ${msg}`);
    assert.ok(/سطل زباله/.test(msg), `confirm must promise recoverability from the trash: ${msg}`);
    assert.equal(deletes().length, before, 'no DELETE may fire before the second click (Q1)');

    await page.click('#confirmBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });

    const d = deletes();
    assert.equal(d.length, before + 1, `exactly one DELETE: ${JSON.stringify(d)}`);
    assert.equal(d[d.length - 1].uid, '0001', 'DELETE targets the by-uid route');

    await page.waitForFunction(() =>
      !Array.from(document.querySelectorAll('movie-card'))
        .some(c => (c.textContent || '').includes('Heat')), null, { timeout: 5000 });
  });

  it('P6b E3: Series also offers delete (uid route supports series)', async () => {
    await openEdit('Breaking Bad');
    const hasDelete = await page.evaluate(() => !!document.querySelector('#editDeleteBtn'));
    assert.ok(hasDelete, 'delete button exists for a Series too');
    await closeEdit();
  });

  // ─── Phase 5 Step 2 — Edit Modal form consistency, LTR numeric inputs & inline genre creation ───

  it('Phase 5 Step 2: synchronizes type-aware modal title, placeholders, poster label, delete button, and validation messages across Movie, Animation, Iranian, and Series', async () => {
    const cases = [
      {
        item: catalog[3], // Interstellar (Movie)
        modalTitle: 'ویرایش فیلم',
        titlePlaceholder: 'عنوان فیلم',
        posterLabel: 'پوستر فیلم',
        plotPlaceholder: 'خلاصه‌ای از داستان فیلم...',
        deleteLabel: 'حذف فیلم',
        titleError: 'عنوان فیلم الزامی است',
        idError: 'شناسه/کد فیلم الزامی است',
        hasGenres: true
      },
      {
        item: catalog[4], // Spirited Away (Animation)
        modalTitle: 'ویرایش انیمیشن',
        titlePlaceholder: 'عنوان انیمیشن',
        posterLabel: 'پوستر انیمیشن',
        plotPlaceholder: 'خلاصه‌ای از داستان انیمیشن...',
        deleteLabel: 'حذف انیمیشن',
        titleError: 'عنوان انیمیشن الزامی است',
        idError: 'شناسه/کد انیمیشن الزامی است',
        hasGenres: false
      },
      {
        item: catalog[5], // A Separation (Iranian)
        modalTitle: 'ویرایش فیلم ایرانی',
        titlePlaceholder: 'عنوان فیلم ایرانی',
        posterLabel: 'پوستر فیلم ایرانی',
        plotPlaceholder: 'خلاصه‌ای از داستان فیلم ایرانی...',
        deleteLabel: 'حذف فیلم ایرانی',
        titleError: 'عنوان فیلم ایرانی الزامی است',
        idError: 'شناسه/کد فیلم ایرانی الزامی است',
        hasGenres: false
      },
      {
        item: catalog[2], // Breaking Bad (Series)
        modalTitle: 'ویرایش سریال',
        titlePlaceholder: 'عنوان سریال',
        posterLabel: 'پوستر سریال',
        plotPlaceholder: 'خلاصه‌ای از داستان سریال...',
        deleteLabel: 'حذف سریال',
        titleError: 'عنوان سریال الزامی است',
        idError: null,
        hasGenres: false
      }
    ];

    for (const c of cases) {
      await openEditByItem(c.item);
      const ui = await page.evaluate(() => ({
        modalTitle: document.querySelector('#editModalTitle')?.textContent?.trim(),
        titlePlaceholder: document.querySelector('#editTitle')?.getAttribute('placeholder'),
        posterLabel: document.querySelector('#editPosterLabel')?.textContent?.trim(),
        plotPlaceholder: document.querySelector('#editPlot')?.getAttribute('placeholder'),
        deleteLabel: document.querySelector('#editDeleteBtn')?.textContent?.trim(),
        hasGenres: !!document.querySelector('#editGenres') && document.querySelector('#editGenres').style.display !== 'none',
        hasId: !!document.querySelector('#editId')
      }));

      assert.equal(ui.modalTitle, c.modalTitle);
      assert.equal(ui.titlePlaceholder, c.titlePlaceholder);
      assert.equal(ui.posterLabel, c.posterLabel);
      assert.equal(ui.plotPlaceholder, c.plotPlaceholder);
      assert.equal(ui.deleteLabel, c.deleteLabel);
      assert.equal(ui.hasGenres, c.hasGenres);
      assert.equal(ui.hasId, c.idError !== null);

      await page.fill('#editTitle', '');
      if (c.idError !== null) {
        await page.fill('#editId', '');
      }
      await page.click('#editSaveBtn');

      const errs = await page.evaluate(() => ({
        titleErr: document.querySelector('#editTitleError')?.textContent?.trim(),
        idErr: document.querySelector('#editIdError')?.textContent?.trim() || null
      }));
      assert.equal(errs.titleErr, c.titleError);
      if (c.idError !== null) {
        assert.equal(errs.idErr, c.idError);
      }
      await closeEdit();
    }
  });

  it('Phase 5 Step 2: uses «بازی» labels and validation messages in Game mode without referring to «فیلم»', async () => {
    await openEditByItem(gamesCatalog[0]);
    const gameUi = await page.evaluate(() => ({
      modalTitle: document.querySelector('#editModalTitle')?.textContent?.trim(),
      titlePlaceholder: document.querySelector('#editTitle')?.getAttribute('placeholder'),
      posterLabel: document.querySelector('#editPosterLabel')?.textContent?.trim(),
      plotPlaceholder: document.querySelector('#editPlot')?.getAttribute('placeholder'),
      deleteLabel: document.querySelector('#editDeleteBtn')?.textContent?.trim(),
      hasIdField: document.querySelector('#editId')?.closest('.edit-form-row')?.style.display !== 'none',
      hasGenres: !!document.querySelector('#editGenres') && document.querySelector('#editGenres').style.display !== 'none',
      hasPlatforms: !!document.querySelector('#editPlatforms')
    }));

    assert.equal(gameUi.modalTitle, 'ویرایش بازی');
    assert.equal(gameUi.titlePlaceholder, 'عنوان بازی');
    assert.equal(gameUi.posterLabel, 'پوستر بازی');
    assert.equal(gameUi.plotPlaceholder, '');
    assert.equal(gameUi.deleteLabel, 'حذف بازی');
    assert.equal(gameUi.hasIdField, false);
    assert.equal(gameUi.hasGenres, false);
    assert.equal(gameUi.hasPlatforms, true);

    await page.fill('#editTitle', '');
    await page.evaluate(() => {
      document.querySelectorAll('#editPlatforms input[type="checkbox"]').forEach(cb => {
        if (cb.checked) cb.click();
      });
    });
    await page.click('#editSaveBtn');

    const errs = await page.evaluate(() => ({
      titleErr: document.querySelector('#editTitleError')?.textContent?.trim(),
      platformErr: document.querySelector('#editPlatformsError')?.textContent?.trim()
    }));
    assert.equal(errs.titleErr, 'عنوان بازی الزامی است');
    assert.equal(errs.platformErr, 'حداقل یک پلتفرم انتخاب کنید');
    await closeEdit();
  });

  it('Phase 5 Step 2: displays required indicators only on fields actually required for the current type and allows saving with optional fields empty', async () => {
    await openEditByItem(catalog[3]); // Interstellar (Movie)
    const movieReq = await page.evaluate(() => ({
      titleReq: !!document.querySelector('#editTitleLabel .required') && document.querySelector('#editTitle')?.hasAttribute('required'),
      idReq: !!document.querySelector('#editIdLabel .required') && document.querySelector('#editId')?.hasAttribute('required'),
      genresReq: !!document.querySelector('#editGenresLabel .required'),
      yearReq: !!document.querySelector('#editYearLabel .required') || document.querySelector('#editYear')?.hasAttribute('required'),
      imdbReq: !!document.querySelector('#editImdbLabel .required') || document.querySelector('#editImdb')?.hasAttribute('required'),
      plotReq: !!document.querySelector('#editPlotLabel .required') || document.querySelector('#editPlot')?.hasAttribute('required'),
      posterReq: !!document.querySelector('#editPosterLabel .required') || document.querySelector('#editPosterInput')?.hasAttribute('required')
    }));
    assert.equal(movieReq.titleReq, true);
    assert.equal(movieReq.idReq, true);
    assert.equal(movieReq.genresReq, true);
    assert.equal(movieReq.yearReq, false, 'Year must not be marked required in Edit Modal');
    assert.equal(movieReq.imdbReq, false, 'IMDB rating must not be marked required in Edit Modal');
    assert.equal(movieReq.plotReq, false, 'Plot summary must not be marked required in Edit Modal');
    assert.equal(movieReq.posterReq, false, 'Poster replacement must not be marked required in Edit Modal');

    await page.fill('#editYear', '');
    await page.fill('#editImdb', '');
    await page.fill('#editPlot', '');
    const beforePuts = puts().length;
    await page.click('#editSaveBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    await page.click('#confirmBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
    assert.equal(puts().length, beforePuts + 1, 'Movie save with empty optional fields must succeed');
    assert.equal(puts()[puts().length - 1].patch.year, null);
    assert.equal(puts()[puts().length - 1].patch.imdbRating, null);

    await openEditByItem(gamesCatalog[0]);
    const gameReq = await page.evaluate(() => ({
      titleReq: !!document.querySelector('#editTitleLabel .required'),
      platformsReq: !!document.querySelector('#editPlatformsLabel .required'),
      idReq: !!document.querySelector('#editIdLabel .required') || document.querySelector('#editId')?.hasAttribute('required')
    }));
    assert.equal(gameReq.titleReq, true);
    assert.equal(gameReq.platformsReq, true);
    assert.equal(gameReq.idReq, false, 'Hidden ID input in Game mode must not be required');
    await closeEdit();
  });

  it('Phase 5 Step 2: applies LTR direction and left text-alignment to numeric fields (#editId, #editYear, #editImdb) while keeping Persian labels RTL', async () => {
    await openEditByItem(catalog[3]);
    const dirs = await page.evaluate(() => {
      const checkInput = (sel) => {
        const el = document.querySelector(sel);
        const cs = window.getComputedStyle(el);
        return {
          dirAttr: el.getAttribute('dir'),
          hasLtrClass: el.classList.contains('ltr-input'),
          direction: cs.direction,
          textAlign: cs.textAlign
        };
      };
      const labelCs = window.getComputedStyle(document.querySelector('#editYearLabel'));
      return {
        id: checkInput('#editId'),
        year: checkInput('#editYear'),
        imdb: checkInput('#editImdb'),
        labelDirection: labelCs.direction
      };
    });

    for (const key of ['id', 'year', 'imdb']) {
      assert.equal(dirs[key].dirAttr, 'ltr', `${key} must have dir="ltr"`);
      assert.equal(dirs[key].hasLtrClass, true, `${key} must have .ltr-input class`);
      assert.equal(dirs[key].direction, 'ltr', `${key} computed direction must be ltr`);
      assert.equal(dirs[key].textAlign, 'left', `${key} computed text-align must be left`);
    }
    assert.equal(dirs.labelDirection, 'rtl', 'Persian labels must remain RTL');
    await closeEdit();
  });

  it('Phase 5 Step 2: rejects invalid and duplicate genre names inline, creates new valid genres as checked checkboxes, and saves them via PUT', async () => {
    await openEditByItem(catalog[3]); // Interstellar (genres: ['Action', 'علمی تخیلی'])

    const countBefore = await page.evaluate(() =>
      document.querySelectorAll('#editGenres input[name="genres"]').length);

    for (const bad of ['', '..', 'Sci/Fi', 'CON']) {
      await page.fill('#editNewGenreInput', bad);
      await page.click('#editGenreCreateBtn');
      const err = await page.evaluate(() => {
        const el = document.querySelector('#editGenresError');
        return el && !el.hidden ? el.textContent.trim() : '';
      });
      assert.equal(err, 'نام ژانر نامعتبر است', `Invalid genre "${bad}" must be rejected`);
    }

    for (const dup of ['Action', 'علمی  تخیلی', 'علمي تخيلي']) {
      await page.fill('#editNewGenreInput', dup);
      await page.click('#editGenreCreateBtn');
      const state = await page.evaluate(() => {
        const el = document.querySelector('#editGenresError');
        const count = document.querySelectorAll('#editGenres input[name="genres"]').length;
        return {
          err: el && !el.hidden ? el.textContent.trim() : '',
          count
        };
      });
      assert.equal(state.err, 'این ژانر قبلاً وجود دارد', `Duplicate genre "${dup}" must be rejected`);
      assert.equal(state.count, countBefore, 'Duplicate genre must not add a new checkbox');
    }

    await page.fill('#editNewGenreInput', 'معمایی');
    await page.click('#editGenreCreateBtn');

    const afterCreate = await page.evaluate(() => {
      const errEl = document.querySelector('#editGenresError');
      const inputVal = document.querySelector('#editNewGenreInput').value;
      const cb = document.querySelector('#editGenres input[name="genres"][value="معمایی"]');
      return {
        errHidden: !errEl || errEl.hidden,
        inputVal,
        exists: !!cb,
        checked: cb ? cb.checked : false
      };
    });
    assert.equal(afterCreate.errHidden, true, 'Error must clear when a valid genre is created');
    assert.equal(afterCreate.inputVal, '', 'New genre input must clear after creation');
    assert.equal(afterCreate.exists, true, 'Newly created genre checkbox must appear immediately');
    assert.equal(afterCreate.checked, true, 'Newly created genre checkbox must be checked immediately');

    await page.fill('#editNewGenreInput', 'تاریخی');
    await page.press('#editNewGenreInput', 'Enter');
    const afterEnter = await page.evaluate(() => {
      const cb = document.querySelector('#editGenres input[name="genres"][value="تاریخی"]');
      const modalOpen = !document.querySelector('edit-modal').classList.contains('hidden');
      return { exists: !!cb, checked: cb ? cb.checked : false, modalOpen };
    });
    assert.equal(afterEnter.exists, true, 'Enter key must add the new genre checkbox');
    assert.equal(afterEnter.checked, true, 'Genre added via Enter must be checked');
    assert.equal(afterEnter.modalOpen, true, 'Enter key in genre input must not submit/close the modal');

    await page.click('#editGenres input[name="genres"][value="تاریخی"]');

    const beforePuts = puts().length;
    await page.click('#editSaveBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    await page.click('#confirmBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });

    assert.equal(puts().length, beforePuts + 1, 'PUT request must be sent');
    const lastPut = puts()[puts().length - 1];
    assert.deepEqual(
      [...lastPut.patch.genres].sort(),
      ['Action', 'علمی تخیلی', 'معمایی'].sort(),
      'Saved PUT payload must include the newly created genre'
    );
  });

  it('Phase 5 Step 2: handles server genre-save failure codes (GENRE_INVALID, GENRE_OP_FAILED) gracefully in #editGenresError while keeping modal open', async () => {
    for (const failure of [
      { status: 400, code: 'GENRE_INVALID', error: 'نام ژانر نامعتبر است' },
      { status: 500, code: 'GENRE_OP_FAILED', error: 'بروزرسانی پوشه ژانرها ناموفق بود؛ تغییرات بازگردانی شد' }
    ]) {
      stub.failState.current = failure;
      try {
        await openEditByItem(catalog[3]);
        await page.fill('#editNewGenreInput', 'نوار');
        await page.click('#editGenreCreateBtn');
        await page.click('#editSaveBtn');
        await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
        await page.click('#confirmBtn');

        await page.waitForFunction((expectedMsg) => {
          const el = document.querySelector('#editGenresError');
          return el && !el.hidden && el.textContent.includes(expectedMsg);
        }, failure.error, { timeout: 5000 });

        const state = await page.evaluate(() => ({
          open: !document.querySelector('edit-modal').classList.contains('hidden'),
          saveBtnDisabled: document.querySelector('#editSaveBtn').disabled,
          btnTextVisible: document.querySelector('#editSaveBtn .btn-text').style.display !== 'none'
        }));
        assert.equal(state.open, true, 'Modal must remain open after server genre failure');
        assert.equal(state.saveBtnDisabled, false, 'Save button must re-enable after server failure');
        assert.equal(state.btnTextVisible, true, 'Save button text must be restored after server failure');
      } finally {
        stub.failState.current = null;
        await closeEdit();
      }
    }
  });

  it('Phase 5 Step 2: preserves existing Game editing workflow end-to-end', async () => {
    await openEditByItem(gamesCatalog[0]);
    await page.fill('#editTitle', 'Elden Ring Shadow');
    const beforePuts = puts().length;
    await page.click('#editSaveBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
    assert.equal(puts().length, beforePuts + 1, 'Game edit without platform removal saves directly via PUT');
    const lastPut = puts()[puts().length - 1];
    assert.equal(lastPut.uid, 'game:elden ring');
    assert.equal(lastPut.patch.title, 'Elden Ring Shadow');
    assert.deepEqual([...lastPut.patch.platforms].sort(), ['PS4', 'PS5']);
  });

  // ─── Phase 5 Step 3 — Edit Modal poster preview, downscaling & upload reliability ───

  /** Helper: render pseudo-random noise on a canvas in the page -> base64 PNG */
  function makePng(width, height) {
    return page.evaluate(({ w, h }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      const img = ctx.createImageData(w, h);
      let seed = 42;
      for (let i = 0; i < img.data.length; i += 4) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        img.data[i] = seed & 0xff;
        img.data[i + 1] = (seed >> 8) & 0xff;
        img.data[i + 2] = (seed >> 16) & 0xff;
        img.data[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      return c.toDataURL('image/png').split(',')[1];
    }, { w: width, h: height });
  }

  it('Phase 5 Step 3: displays existing poster preview when EditModal opens and falls back to SVG placeholder when existing poster fails to load', async () => {
    await openEditByItem(catalog[1]); // Inception (/api/poster/0002)
    const existingState = await page.evaluate(() => {
      const wrap = document.querySelector('#editPosterPreview');
      const img = document.querySelector('#editPosterPreviewImg');
      const resetBtn = document.querySelector('#editPosterResetBtn');
      const sizeHint = document.querySelector('#editPosterSizeHint');
      return {
        wrapHidden: wrap.hidden,
        src: img.getAttribute('src'),
        sourceAttr: img.getAttribute('data-poster-source'),
        resetHidden: resetBtn.hidden,
        sizeHintText: sizeHint.textContent
      };
    });
    assert.equal(existingState.wrapHidden, false, 'Poster preview wrapper must be visible when opening an item');
    assert.equal(existingState.src, '/api/poster/0002', 'Preview must show existing item poster URL initially');
    assert.equal(existingState.sourceAttr, 'existing', 'Preview must mark data-poster-source="existing"');
    assert.equal(existingState.resetHidden, true, 'Reset poster button must be hidden when showing existing poster');
    assert.equal(existingState.sizeHintText, '', 'Size hint must be empty before selecting replacement poster');

    // Open item with broken poster URL (/api/poster/missing -> 404 in ui-stub)
    await openEditByItem(catalog[2]); // Breaking Bad (/api/poster/missing)
    await page.waitForFunction(() => {
      const img = document.querySelector('#editPosterPreviewImg');
      return img && (img.getAttribute('src') || '').startsWith('data:image/svg+xml');
    }, null, { timeout: 5000 });
    const fallbackSrc = await page.getAttribute('#editPosterPreviewImg', 'src');
    assert.ok(fallbackSrc.startsWith('data:image/svg+xml'), 'Broken existing poster URL must fall back to generated SVG placeholder');
    await closeEdit();
  });

  it('Phase 5 Step 3: selecting a valid replacement poster updates preview, size hint, and reset button, and resetting restores existing poster while revoking object URLs', async () => {
    await openEditByItem(catalog[3]); // Interstellar (/api/poster/0101)
    const b64 = await makePng(320, 480);
    const smallPng = Buffer.from(b64, 'base64');

    // Track URL.createObjectURL / URL.revokeObjectURL calls in page
    await page.evaluate(() => {
      window.__createdPosterUrls = [];
      window.__revokedPosterUrls = [];
      const origCreate = URL.createObjectURL.bind(URL);
      const origRevoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        const u = origCreate(blob);
        window.__createdPosterUrls.push(u);
        return u;
      };
      URL.revokeObjectURL = (u) => {
        window.__revokedPosterUrls.push(u);
        return origRevoke(u);
      };
    });

    await page.setInputFiles('#editPosterInput', {
      name: 'replacement-poster.png',
      mimeType: 'image/png',
      buffer: smallPng
    });

    await page.waitForFunction(() => {
      const img = document.querySelector('#editPosterPreviewImg');
      return img && img.getAttribute('data-poster-source') === 'replacement';
    }, null, { timeout: 5000 });

    const repState = await page.evaluate(() => {
      const img = document.querySelector('#editPosterPreviewImg');
      return {
        src: img.getAttribute('src'),
        sourceAttr: img.getAttribute('data-poster-source'),
        nameText: document.querySelector('#editPosterName').textContent,
        sizeText: document.querySelector('#editPosterSizeHint').textContent,
        resetHidden: document.querySelector('#editPosterResetBtn').hidden,
        errHidden: document.querySelector('#editPosterError').hidden,
        createdCount: window.__createdPosterUrls.length
      };
    });

    assert.ok(repState.src.startsWith('data:image/'), 'Replacement preview must display processed data URL');
    assert.equal(repState.sourceAttr, 'replacement', 'Replacement preview must set data-poster-source="replacement"');
    assert.equal(repState.nameText, 'replacement-poster.png', 'File name label must show selected file name');
    assert.match(repState.sizeText, /حجم نهایی:\s*\d+\s*KB/, 'Size hint must display processed KB size in Persian');
    assert.equal(repState.resetHidden, false, 'Reset button must be visible when replacement poster is staged');
    assert.equal(repState.errHidden, true, 'Poster error must remain hidden for valid replacement');
    assert.equal(repState.createdCount, 1, 'Object URL must be created for selected replacement');

    // Click reset button (#editPosterResetBtn) -> restores existing poster and revokes object URL
    await page.click('#editPosterResetBtn');

    const afterReset = await page.evaluate(() => {
      const img = document.querySelector('#editPosterPreviewImg');
      return {
        src: img.getAttribute('src'),
        sourceAttr: img.getAttribute('data-poster-source'),
        nameText: document.querySelector('#editPosterName').textContent,
        sizeText: document.querySelector('#editPosterSizeHint').textContent,
        resetHidden: document.querySelector('#editPosterResetBtn').hidden,
        inputVal: document.querySelector('#editPosterInput').value,
        revokedCount: window.__revokedPosterUrls.length,
        createdUrl: window.__createdPosterUrls[0],
        revokedUrl: window.__revokedPosterUrls[0]
      };
    });

    assert.equal(afterReset.src, '/api/poster/0101', 'Resetting replacement must restore existing poster URL');
    assert.equal(afterReset.sourceAttr, 'existing', 'Resetting replacement must restore data-poster-source="existing"');
    assert.equal(afterReset.nameText, '', 'Resetting replacement must clear file name label');
    assert.equal(afterReset.sizeText, '', 'Resetting replacement must clear size hint');
    assert.equal(afterReset.resetHidden, true, 'Resetting replacement must hide reset button');
    assert.equal(afterReset.inputVal, '', 'Resetting replacement must clear file input value');
    assert.equal(afterReset.revokedCount, 1, 'Resetting replacement must revoke temporary object URL');
    assert.equal(afterReset.revokedUrl, afterReset.createdUrl, 'Revoked URL must match created object URL');
    await closeEdit();
  });

  it('Phase 5 Step 3: switching edited items or closing/reopening EditModal clears staged replacement poster and revokes object URLs with no stale preview', async () => {
    await openEditByItem(catalog[4]); // Spirited Away (/api/poster/0102)
    const b64 = await makePng(240, 360);
    const smallPng = Buffer.from(b64, 'base64');

    await page.evaluate(() => {
      window.__createdPosterUrls = [];
      window.__revokedPosterUrls = [];
    });

    await page.setInputFiles('#editPosterInput', {
      name: 'spirited-new.png',
      mimeType: 'image/png',
      buffer: smallPng
    });
    await page.waitForFunction(() =>
      document.querySelector('#editPosterPreviewImg')?.getAttribute('data-poster-source') === 'replacement',
    null, { timeout: 5000 });

    // Switch directly to editing another item (Inception /api/poster/0002)
    await openEditByItem(catalog[1]);
    const switchedState = await page.evaluate(() => {
      const img = document.querySelector('#editPosterPreviewImg');
      return {
        src: img.getAttribute('src'),
        sourceAttr: img.getAttribute('data-poster-source'),
        nameText: document.querySelector('#editPosterName').textContent,
        sizeText: document.querySelector('#editPosterSizeHint').textContent,
        resetHidden: document.querySelector('#editPosterResetBtn').hidden,
        revokedCount: window.__revokedPosterUrls.length
      };
    });
    assert.equal(switchedState.src, '/api/poster/0002', 'Switching to another item must show the new item existing poster');
    assert.equal(switchedState.sourceAttr, 'existing', 'Switching items must reset data-poster-source to existing');
    assert.equal(switchedState.nameText, '', 'Switching items must clear staged poster file name');
    assert.equal(switchedState.sizeText, '', 'Switching items must clear staged poster size hint');
    assert.equal(switchedState.resetHidden, true, 'Switching items must hide reset button');
    assert.ok(switchedState.revokedCount >= 1, 'Switching items must revoke previous object URL');

    // Stage another replacement on Inception, then cancel/close and reopen Inception
    await page.setInputFiles('#editPosterInput', {
      name: 'inception-temp.png',
      mimeType: 'image/png',
      buffer: smallPng
    });
    await page.waitForFunction(() =>
      document.querySelector('#editPosterPreviewImg')?.getAttribute('data-poster-source') === 'replacement',
    null, { timeout: 5000 });

    await closeEdit();
    await openEditByItem(catalog[1]);

    const reopenedState = await page.evaluate(() => {
      const img = document.querySelector('#editPosterPreviewImg');
      return {
        src: img.getAttribute('src'),
        sourceAttr: img.getAttribute('data-poster-source'),
        nameText: document.querySelector('#editPosterName').textContent,
        resetHidden: document.querySelector('#editPosterResetBtn').hidden
      };
    });
    assert.equal(reopenedState.src, '/api/poster/0002', 'Reopening after cancel must preserve original existing poster');
    assert.equal(reopenedState.sourceAttr, 'existing', 'Reopening after cancel must not show stale replacement');
    assert.equal(reopenedState.nameText, '', 'Reopening after cancel must have empty poster file name');
    assert.equal(reopenedState.resetHidden, true, 'Reopening after cancel must hide reset button');
    await closeEdit();
  });

  it('Phase 5 Step 3: downscales and compresses large (>4 MB, 1600x1600) poster images before preview and PUT upload', async () => {
    await openEditByItem(catalog[3]); // Interstellar
    const b64 = await makePng(1600, 1600);
    const bigPng = Buffer.from(b64, 'base64');
    assert.ok(bigPng.length > 4 * 1024 * 1024,
      `fixture PNG must exceed 4 MB so downscaling is exercised, got ${bigPng.length}`);

    await page.setInputFiles('#editPosterInput', {
      name: 'huge-edit-poster.png',
      mimeType: 'image/png',
      buffer: bigPng
    });

    await page.waitForFunction(() => {
      const hint = document.querySelector('#editPosterSizeHint');
      return hint && hint.textContent.includes('حجم نهایی');
    }, null, { timeout: 10000 });

    // Verify preview image itself reflects the processed (downscaled <= 1400px JPEG) image
    const previewDims = await page.evaluate(async () => {
      const img = document.querySelector('#editPosterPreviewImg');
      const src = img.getAttribute('src');
      const probe = new Image();
      await new Promise((res, rej) => { probe.onload = res; probe.onerror = rej; probe.src = src; });
      return {
        isJpeg: src.startsWith('data:image/jpeg;base64,'),
        w: probe.naturalWidth,
        h: probe.naturalHeight,
        sourceAttr: img.getAttribute('data-poster-source')
      };
    });
    assert.equal(previewDims.sourceAttr, 'replacement');
    assert.equal(previewDims.isJpeg, true, 'Preview must reflect processed JPEG data URL');
    assert.ok(previewDims.w <= 1400 && previewDims.h <= 1400,
      `Preview dimensions must be downscaled to <=1400px, got ${previewDims.w}x${previewDims.h}`);

    const beforePuts = puts().length;
    await page.click('#editSaveBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    await page.click('#confirmBtn');
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });

    assert.equal(puts().length, beforePuts + 1, 'Saving with downscaled poster must send PUT');
    const sentPoster = puts()[puts().length - 1].patch.poster;
    assert.ok(typeof sentPoster === 'string' && sentPoster.startsWith('data:image/jpeg;base64,'),
      'PUT payload poster must be re-encoded as data:image/jpeg');

    const b64Part = sentPoster.split(',')[1];
    const byteLen = Buffer.from(b64Part, 'base64').length;
    assert.ok(byteLen < 1.5 * 1024 * 1024,
      `Downscaled PUT payload must be well under 8 MB server cap (<1.5 MB expected), got ${byteLen}`);
    assert.ok(byteLen < bigPng.length / 4,
      `Downscaled PUT payload (${byteLen} B) must be >= 4x smaller than source (${bigPng.length} B)`);
  });

  it('Phase 5 Step 3: rejects unsupported formats, oversized (>30 MB) files, and corrupt images while preserving the existing poster preview', async () => {
    await openEditByItem(catalog[3]); // Interstellar (/api/poster/0101)

    // 1. Unsupported extension (.txt)
    await page.setInputFiles('#editPosterInput', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image')
    });

    await page.waitForFunction(() => {
      const el = document.querySelector('#editPosterError');
      return el && !el.hidden && el.textContent.trim().length > 0;
    }, null, { timeout: 5000 });

    let state = await page.evaluate(() => ({
      err: document.querySelector('#editPosterError').textContent.trim(),
      src: document.querySelector('#editPosterPreviewImg').getAttribute('src'),
      sourceAttr: document.querySelector('#editPosterPreviewImg').getAttribute('data-poster-source'),
      resetHidden: document.querySelector('#editPosterResetBtn').hidden
    }));
    assert.match(state.err, /فرمت تصویر نامعتبر است/, 'Unsupported format must show Persian format error');
    assert.equal(state.src, '/api/poster/0101', 'Existing poster preview must be retained on format error');
    assert.equal(state.sourceAttr, 'existing', 'data-poster-source must remain existing on format error');
    assert.equal(state.resetHidden, true, 'Reset button must remain hidden on format error');

    // 2. Corrupt/undecodable image with valid extension (.jpg containing HTML)
    await page.setInputFiles('#editPosterInput', {
      name: 'corrupt.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('<html>not a real jpeg</html>')
    });

    await page.waitForFunction(() => {
      const el = document.querySelector('#editPosterError');
      return el && !el.hidden && el.textContent.includes('تصویر پوستر قابل پردازش نیست');
    }, null, { timeout: 5000 });

    state = await page.evaluate(() => ({
      err: document.querySelector('#editPosterError').textContent.trim(),
      src: document.querySelector('#editPosterPreviewImg').getAttribute('src'),
      sourceAttr: document.querySelector('#editPosterPreviewImg').getAttribute('data-poster-source')
    }));
    assert.equal(state.err, 'تصویر پوستر قابل پردازش نیست', 'Corrupt image must show Persian decode error');
    assert.equal(state.src, '/api/poster/0101', 'Existing poster preview must be retained on corrupt image error');
    assert.equal(state.sourceAttr, 'existing');

    // 3. Oversized file (> 30 MB) via synthetic File dispatch on #editPosterInput
    await page.evaluate(() => {
      const input = document.querySelector('#editPosterInput');
      const fakeBigFile = new File([new Uint8Array(16)], 'oversized.jpg', { type: 'image/jpeg' });
      Object.defineProperty(fakeBigFile, 'size', { value: 31 * 1024 * 1024 });
      const dt = new window.DataTransfer();
      dt.items.add(fakeBigFile);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    await page.waitForFunction(() => {
      const el = document.querySelector('#editPosterError');
      return el && !el.hidden && el.textContent.includes('حجم فایل بیش از حد مجاز است');
    }, null, { timeout: 5000 });

    state = await page.evaluate(() => ({
      err: document.querySelector('#editPosterError').textContent.trim(),
      src: document.querySelector('#editPosterPreviewImg').getAttribute('src'),
      sourceAttr: document.querySelector('#editPosterPreviewImg').getAttribute('data-poster-source')
    }));
    assert.match(state.err, /حجم فایل بیش از حد مجاز است/, 'Oversized (>30 MB) file must show Persian size error');
    assert.equal(state.src, '/api/poster/0101', 'Existing poster preview must be retained on oversized file error');
    assert.equal(state.sourceAttr, 'existing');
    await closeEdit();
  });

  it('Phase 5 Step 3: handles server poster upload failures (POSTER_WRITE_FAILED) gracefully while keeping modal open, preserving existing poster on cancel, and preventing duplicate PUT submissions', async () => {
    const b64 = await makePng(200, 300);
    const smallPng = Buffer.from(b64, 'base64');

    stub.failState.current = {
      status: 500,
      code: 'POSTER_WRITE_FAILED',
      error: 'ذخیره پوستر ناموفق بود'
    };

    try {
      await openEditByItem(catalog[3]); // Interstellar (/api/poster/0101)
      await page.setInputFiles('#editPosterInput', {
        name: 'valid-replacement.png',
        mimeType: 'image/png',
        buffer: smallPng
      });
      await page.waitForFunction(() =>
        document.querySelector('#editPosterPreviewImg')?.getAttribute('data-poster-source') === 'replacement',
      null, { timeout: 5000 });

      await page.click('#editSaveBtn');
      await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
      await page.click('#confirmBtn');

      await page.waitForFunction(() => {
        const el = document.querySelector('#editPosterError');
        return el && !el.hidden && el.textContent.includes('ذخیره پوستر ناموفق بود');
      }, null, { timeout: 5000 });

      const errState = await page.evaluate(() => ({
        open: !document.querySelector('edit-modal').classList.contains('hidden'),
        saveDisabled: document.querySelector('#editSaveBtn').disabled,
        posterErr: document.querySelector('#editPosterError').textContent.trim()
      }));
      assert.equal(errState.open, true, 'EditModal must remain open when server poster write fails');
      assert.equal(errState.saveDisabled, false, 'Save button must re-enable after server failure');
      assert.equal(errState.posterErr, 'ذخیره پوستر ناموفق بود');

      // Cancel and verify existing poster is still intact in catalog / on reopen
      await closeEdit();
      await openEditByItem(catalog[3]);
      const preservedSrc = await page.getAttribute('#editPosterPreviewImg', 'src');
      assert.equal(preservedSrc, '/api/poster/0101', 'Existing poster must remain preserved when upload fails and user cancels');
      await closeEdit();
    } finally {
      stub.failState.current = null;
    }

    // Verify duplicate rapid clicks during save only send 1 PUT request
    await openEditByItem(catalog[3]);
    await page.fill('#editTitle', 'Interstellar DoubleClick Check');
    const beforePuts = puts().length;
    await page.click('#editSaveBtn');
    await page.waitForSelector('confirm-modal.open .modal-dialog', { timeout: 5000 });
    await page.evaluate(() => {
      const editModal = document.getElementById('editModal');
      const formData = {
        title: 'Interstellar DoubleClick Check',
        id: '0101',
        year: 2014,
        imdbRating: 8.7,
        plotSummary: 'Space exploration',
        genres: ['Action', 'علمی تخیلی']
      };
      // Trigger _performSave multiple times concurrently while in-flight
      editModal._performSave(formData);
      editModal._performSave(formData);
      document.querySelector('#confirmBtn').click();
    });
    await page.waitForFunction(() =>
      document.querySelector('edit-modal')?.classList.contains('hidden'), null, { timeout: 5000 });
    assert.equal(puts().length, beforePuts + 1, 'Concurrent/duplicate save calls while in-flight must only emit a single PUT request');
  });
});
