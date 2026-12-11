/**
 * EditModal Component
 * Modal dialog for managers to edit movie details (P6a E1: genres + poster + inline errors)
 * P6c E4: games edit here too — platform checkboxes replace the movie fields,
 * the delete button says «حذف بازی» and hits the same by-uid DELETE.
 */

import { store, showToast } from '../store.js';
import { api } from '../utils/api.js';
import { html, raw } from '../utils/html.js';
import { trapFocus } from '../utils/dialog.js';
import { normalizeFa } from '../utils/text.js';
import { generatePosterPlaceholder, idOrTitle } from '../utils/helpers.js';
import { config } from '../config.js';
import {
  downscalePoster,
  MAX_POSTER_BYTES,
  MAX_BACKEND_POSTER_BYTES
} from './add-modal.js';

const WIN_RESERVED_GENRE = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

const EDIT_TYPE_META = {
  Movie: {
    noun: 'فیلم',
    modalTitle: 'ویرایش فیلم',
    titlePlaceholder: 'عنوان فیلم',
    posterLabel: 'پوستر فیلم',
    plotPlaceholder: 'خلاصه‌ای از داستان فیلم...',
    deleteLabel: 'حذف فیلم'
  },
  Animation: {
    noun: 'انیمیشن',
    modalTitle: 'ویرایش انیمیشن',
    titlePlaceholder: 'عنوان انیمیشن',
    posterLabel: 'پوستر انیمیشن',
    plotPlaceholder: 'خلاصه‌ای از داستان انیمیشن...',
    deleteLabel: 'حذف انیمیشن'
  },
  Iranian: {
    noun: 'فیلم ایرانی',
    modalTitle: 'ویرایش فیلم ایرانی',
    titlePlaceholder: 'عنوان فیلم ایرانی',
    posterLabel: 'پوستر فیلم ایرانی',
    plotPlaceholder: 'خلاصه‌ای از داستان فیلم ایرانی...',
    deleteLabel: 'حذف فیلم ایرانی'
  },
  Series: {
    noun: 'سریال',
    modalTitle: 'ویرایش سریال',
    titlePlaceholder: 'عنوان سریال',
    posterLabel: 'پوستر سریال',
    plotPlaceholder: 'خلاصه‌ای از داستان سریال...',
    deleteLabel: 'حذف سریال'
  },
  Game: {
    noun: 'بازی',
    modalTitle: 'ویرایش بازی',
    titlePlaceholder: 'عنوان بازی',
    posterLabel: 'پوستر بازی',
    plotPlaceholder: '',
    deleteLabel: 'حذف بازی'
  }
};

/**
 * Q6: structured error code → the inline slot that must show the message.
 * The Persian text from the server is displayed verbatim — never parsed.
 * Anything unmapped (or 409 without a known code) lands in #editFormError.
 */
const CODE_FIELD = {
  TITLE_REQUIRED: '#editTitleError',
  TITLE_INVALID: '#editTitleError',
  GAME_EXISTS: '#editTitleError',
  PLATFORM_INVALID: '#editPlatformsError',
  ID_REQUIRED: '#editIdError',
  ID_TAKEN: '#editIdError',
  YEAR_INVALID: '#editYearError',
  RATING_INVALID: '#editImdbError',
  GENRE_REQUIRED: '#editGenresError',
  GENRE_INVALID: '#editGenresError',
  NON_MOVIE_GENRE_EDIT: '#editGenresError',
  GENRE_OP_FAILED: '#editGenresError',
  IMG_REQUIRED: '#editPosterError',
  IMG_INVALID: '#editPosterError',
  IMG_UNSUPPORTED: '#editPosterError',
  IMG_TOO_LARGE: '#editPosterError',
  POSTER_WRITE_FAILED: '#editPosterError'
};

class EditModal extends HTMLElement {
  constructor() {
    super();
    this._movie = null;
    this._lastEditedUid = null;
    this._releaseFocus = null;
    this._posterFile = null;
    this._posterPreview = null;
    this._posterObjectUrl = null;
    this._existingPosterUrl = null;
    this._posterSeq = 0;
    this._posterProcessingPromise = null;
    this._posterProcessingInFlight = false;
    this._genres = [];
    this._addingGenre = false;
    this._saving = false;
  }

  _revokePosterObjectUrl() {
    if (this._posterObjectUrl) {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(this._posterObjectUrl); } catch {}
      }
      this._posterObjectUrl = null;
    }
  }

  disconnectedCallback() {
    this._posterSeq++;
    this._posterProcessingPromise = null;
    this._posterProcessingInFlight = false;
    this._revokePosterObjectUrl();
    if (this._releaseFocus) {
      this._releaseFocus({ restoreFocus: false });
      this._releaseFocus = null;
    }
  }

  _resolveType(m) {
    if (!m) return 'Movie';
    if (this._isGame(m)) return 'Game';
    if (this._isSeries(m)) return 'Series';
    if (m.type === 'Animation' || m.type === 'Iranian' || m.type === 'Movie') {
      return m.type;
    }
    return 'Movie';
  }

  _getTypeMeta(m) {
    const type = this._resolveType(m);
    return EDIT_TYPE_META[type] || EDIT_TYPE_META.Movie;
  }

  show(movie) {
    if (!movie) return;
    this._posterSeq++;
    this._posterProcessingPromise = null;
    this._posterProcessingInFlight = false;
    this._revokePosterObjectUrl();
    this._movie = movie;
    this._lastEditedUid = movie.uid != null ? movie.uid : null;
    this._posterFile = null;
    this._posterPreview = null;
    this._existingPosterUrl = (movie && movie.poster)
      ? String(movie.poster)
      : generatePosterPlaceholder(movie.title || '', idOrTitle(movie));
    this._addingGenre = false;
    this._saving = false;
    // Movie-only: checkbox chips from the catalog's genres (Q2), plus this
    // movie's own genres in case the catalog list is stale.
    this._genres = movie.type === 'Movie'
      ? [...new Set([...(store.state.genres || []), ...(movie.genres || [])])]
      : [];
    this.classList.remove('hidden');
    this.render();
    const dialog = this.querySelector('#editModalDialog');
    if (this._releaseFocus) {
      this._releaseFocus.updateContainer(dialog);
    } else {
      this._releaseFocus = trapFocus(dialog, {
        onClose: () => this.hide(),
        lockScroll: true,
        fallbackFocus: () => this._resolveFallbackFocus()
      });
    }
  }

  _resolveFallbackFocus() {
    if (this._lastEditedUid != null) {
      const targetUid = String(this._lastEditedUid);
      const cards = document.querySelectorAll('movie-grid [data-uid]');
      for (const card of cards) {
        if (card.dataset.uid === targetUid) {
          return card.querySelector('[data-action="edit"]') || card;
        }
      }
    }
    return document.getElementById('adminPanelBtn') || document.getElementById('loginBtn');
  }

  hide() {
    this._posterSeq++;
    this._posterProcessingPromise = null;
    this._posterProcessingInFlight = false;
    this._revokePosterObjectUrl();
    this.classList.add('hidden');
    this._movie = null;
    this._posterFile = null;
    this._posterPreview = null;
    this._existingPosterUrl = null;
    this._addingGenre = false;
    this._saving = false;
    if (this._releaseFocus) {
      this._releaseFocus();
      this._releaseFocus = null;
    }
  }

  _isSeries(m) {
    if (!m) return false;
    // Games carry no id but are NOT series — they get their own branch (E4)
    if (this._isGame(m)) return false;
    return m.type === 'Series' || m.id == null ||
      (m.uid != null && String(m.uid).startsWith('series:'));
  }

  _isMovie(m) {
    return !!m && m.type === 'Movie';
  }

  /** Games: typed Game or a `game:` uid (P6c E4). */
  _isGame(m) {
    if (!m) return false;
    return m.type === 'Game' ||
      (m.uid != null && String(m.uid).startsWith('game:'));
  }

  _renderGenreSection(m) {
    if (this._isGame(m)) {
      // The group must still EXIST (hidden) so the form layout stays stable;
      // games have no genres (I8).
      return html`<div class="edit-form-group" id="editGenres" style="display:none"></div>`;
    }
    if (!this._isMovie(m)) return '';
    const boxes = this._genres.map(g => html`
      <label class="genre-checkbox">
        <input type="checkbox" name="genres" value="${g}">
        <span class="genre-checkbox-label">${g}</span>
      </label>
    `).join('');
    return html`
      <div class="edit-form-group" id="editGenres">
        <label id="editGenresLabel">ژانرها <span class="required">*</span></label>
        <div class="edit-genre-list" id="editGenreList">${raw(boxes)}</div>
        <div class="genre-create-row">
          <input type="text" id="editNewGenreInput" placeholder="نام ژانر جدید..." maxlength="60">
          <button type="button" class="btn btn-secondary btn-sm" id="editGenreCreateBtn">افزودن</button>
        </div>
        <span class="edit-form-error" id="editGenresError" hidden></span>
      </div>`;
  }

  _renderPlatformSection(m) {
    if (!this._isGame(m)) return '';
    return html`
      <div class="edit-form-group" id="editPlatforms">
        <label id="editPlatformsLabel">پلتفرم <span class="required">*</span></label>
        <div class="edit-genre-list">
          <label class="genre-checkbox">
            <input type="checkbox" name="platforms" value="PS4">
            <span class="genre-checkbox-label">PS4</span>
          </label>
          <label class="genre-checkbox">
            <input type="checkbox" name="platforms" value="PS5">
            <span class="genre-checkbox-label">PS5</span>
          </label>
        </div>
        <span class="edit-form-error" id="editPlatformsError" hidden></span>
      </div>`;
  }

  _renderPosterSection(m) {
    const meta = this._getTypeMeta(m);
    const previewSrc = this._posterPreview || this._existingPosterUrl ||
      generatePosterPlaceholder(m.title || '', idOrTitle(m));
    const sourceType = this._posterPreview ? 'replacement' : 'existing';
    return html`
      <div class="edit-form-group">
        <label for="editPosterInput" id="editPosterLabel">${meta.posterLabel}</label>
        <div class="poster-upload-area edit-poster-upload-area" id="editPosterUploadArea">
          <div class="poster-preview edit-poster-preview" id="editPosterPreview">
            <img
              src="${previewSrc}"
              alt="${m.title || meta.posterLabel}"
              class="poster-preview-img"
              id="editPosterPreviewImg"
              data-poster-source="${sourceType}"
            >
          </div>
        </div>
        <div class="edit-poster-controls">
          <input type="file" id="editPosterInput" accept="image/jpeg,image/png,image/webp,image/avif">
          <button type="button" class="btn btn-secondary btn-sm edit-poster-reset-btn" id="editPosterResetBtn" hidden>بازگردانی پوستر فعلی</button>
        </div>
        <span class="edit-poster-name" id="editPosterName"></span>
        <div class="poster-size-hint" id="editPosterSizeHint"></div>
        <span class="edit-form-error" id="editPosterError" hidden></span>
      </div>`;
  }

  render() {
    const m = this._movie;
    if (!m) return;
    const isSeries = this._isSeries(m);
    const isGame = this._isGame(m);
    const meta = this._getTypeMeta(m);
    const requiresId = !isSeries && !isGame;
    const idField = isSeries ? '' : html`
              <div class="edit-form-group">
                <label for="editId" id="editIdLabel">شناسه/کد${requiresId ? raw(' <span class="required">*</span>') : ''}</label>
                <input type="number" id="editId" name="id" class="ltr-input" dir="ltr" ${requiresId ? raw('required aria-required="true"') : ''} value="${m.id || ''}" placeholder="مثال: 5273">
                <span class="edit-form-error" id="editIdError" hidden></span>
              </div>`;

    this.innerHTML = html`
      <div class="edit-modal-backdrop" id="editBackdrop">
        <div class="edit-modal" id="editModalDialog" role="dialog" aria-modal="true" aria-labelledby="editModalTitle">
          <div class="edit-modal-header">
            <h2 class="edit-modal-title" id="editModalTitle">${meta.modalTitle}</h2>
            <button type="button" class="edit-modal-close modal-close" id="editClose" title="بستن" aria-label="بستن">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
              </svg>
            </button>
          </div>
          <form class="edit-modal-body" id="editForm" novalidate>
            <div class="edit-form-error edit-form-error-block" id="editFormError" role="alert" hidden></div>
            <div class="edit-form-group">
              <label for="editTitle" id="editTitleLabel">عنوان <span class="required">*</span></label>
              <input type="text" id="editTitle" name="title" required aria-required="true" value="${m.title || ''}" placeholder="${meta.titlePlaceholder}">
              <span class="edit-form-error" id="editTitleError" hidden></span>
            </div>
            <div class="edit-form-row" style="${isGame ? 'display:none' : ''}">
              <div class="edit-form-group">
                <label for="editYear" id="editYearLabel">سال انتشار</label>
                <input type="number" id="editYear" name="year" class="ltr-input" dir="ltr" min="1900" max="2100" value="${m.year || ''}" placeholder="مثال: 2024">
                <span class="edit-form-error" id="editYearError" hidden></span>
              </div>
              ${raw(idField)}
            </div>
            <div class="edit-form-group" style="${isGame ? 'display:none' : ''}">
              <label for="editImdb" id="editImdbLabel">امتیاز IMDB</label>
              <input type="number" id="editImdb" name="imdbRating" class="ltr-input" dir="ltr" step="0.1" min="0" max="10" value="${m.imdbRating || ''}" placeholder="مثال: 8.5">
              <span class="edit-form-error" id="editImdbError" hidden></span>
            </div>
            <div class="edit-form-group" style="${isGame ? 'display:none' : ''}">
              <label for="editPlot" id="editPlotLabel">خلاصه داستان</label>
              <textarea id="editPlot" name="plotSummary" rows="4" placeholder="${meta.plotPlaceholder}">${m.plotSummary || ''}</textarea>
            </div>
            ${raw(this._renderGenreSection(m))}
            ${raw(this._renderPlatformSection(m))}
            ${raw(this._renderPosterSection(m))}
            <div class="edit-form-actions">
              <button type="button" class="btn btn-danger edit-delete-btn" id="editDeleteBtn">${meta.deleteLabel}</button>
              <button type="button" class="btn btn-secondary" id="editCancelBtn">انصراف</button>
              <button type="submit" class="btn btn-primary" id="editSaveBtn">
                <span class="btn-text">ذخیره</span>
                <span class="btn-loading" style="display:none;">در حال ذخیره...</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    `;

    this._bindEvents();
  }

  _bindEvents() {
    this.querySelector('#editClose').addEventListener('click', () => this.hide());
    this.querySelector('#editCancelBtn').addEventListener('click', () => this.hide());
    this.querySelector('#editDeleteBtn')?.addEventListener('click', () => this._handleDelete());
    this.querySelector('#editBackdrop').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.hide();
    });
    this.querySelector('#editModalDialog').addEventListener('click', (e) => e.stopPropagation());
    this.querySelector('#editForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this._handleSubmit();
    });

    // Pre-check this movie's genres (Movie only)
    const selected = new Set(this._movie && this._movie.genres ? this._movie.genres : []);
    this.querySelectorAll('#editGenres input[name="genres"]').forEach(cb => {
      cb.checked = selected.has(cb.value);
    });

    const genreCreateBtn = this.querySelector('#editGenreCreateBtn');
    const newGenreInput = this.querySelector('#editNewGenreInput');
    if (genreCreateBtn) {
      genreCreateBtn.addEventListener('click', () => this._handleAddGenre());
    }
    if (newGenreInput) {
      newGenreInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this._handleAddGenre();
        }
      });
    }

    // Pre-check the game's platforms (P6c E4)
    const platforms = new Set(this._movie && this._movie.platforms ? this._movie.platforms : []);
    this.querySelectorAll('#editPlatforms input[name="platforms"]').forEach(cb => {
      cb.checked = platforms.has(cb.value);
    });

    const previewImg = this.querySelector('#editPosterPreviewImg');
    if (previewImg) {
      previewImg.addEventListener('error', () => {
        if (!this._movie || previewImg.getAttribute('data-poster-fallback') === 'true') return;
        if (previewImg.getAttribute('data-poster-source') === 'existing') {
          previewImg.setAttribute('data-poster-fallback', 'true');
          previewImg.src = generatePosterPlaceholder(this._movie.title || '', idOrTitle(this._movie));
        }
      });
    }

    const uploadArea = this.querySelector('#editPosterUploadArea');
    const posterInput = this.querySelector('#editPosterInput');
    const resetBtn = this.querySelector('#editPosterResetBtn');

    if (uploadArea && posterInput) {
      uploadArea.addEventListener('click', () => posterInput.click());
      uploadArea.addEventListener('dragover', (e) => {
        e.preventDefault();
        uploadArea.classList.add('dragover');
      });
      uploadArea.addEventListener('dragleave', () => {
        uploadArea.classList.remove('dragover');
      });
      uploadArea.addEventListener('drop', (e) => {
        e.preventDefault();
        uploadArea.classList.remove('dragover');
        const files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length > 0) {
          this._startPosterSelect(files[0]);
        }
      });
    }

    if (posterInput) {
      posterInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files.length ? e.target.files[0] : null;
        this._startPosterSelect(file);
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this._posterSeq++;
        this._posterProcessingPromise = null;
        this._posterProcessingInFlight = false;
        this._clearErrors('#editPosterError');
        this._restoreExistingPosterPreview();
      });
    }
  }

  _startPosterSelect(file) {
    this._posterProcessingInFlight = true;
    const p = this._handlePosterSelect(file).finally(() => {
      if (this._posterProcessingPromise === p) {
        this._posterProcessingInFlight = false;
      }
    });
    this._posterProcessingPromise = p;
    return p;
  }

  _restoreExistingPosterPreview() {
    this._revokePosterObjectUrl();
    this._posterFile = null;
    this._posterPreview = null;
    const m = this._movie;
    const fallbackUrl = m
      ? (this._existingPosterUrl || generatePosterPlaceholder(m.title || '', idOrTitle(m)))
      : '';
    const imgEl = this.querySelector('#editPosterPreviewImg');
    if (imgEl && fallbackUrl) {
      imgEl.removeAttribute('data-poster-fallback');
      imgEl.setAttribute('data-poster-source', 'existing');
      imgEl.src = fallbackUrl;
    }
    const nameEl = this.querySelector('#editPosterName');
    if (nameEl) nameEl.textContent = '';
    const hintEl = this.querySelector('#editPosterSizeHint');
    if (hintEl) hintEl.textContent = '';
    const resetBtn = this.querySelector('#editPosterResetBtn');
    if (resetBtn) resetBtn.hidden = true;
    const inputEl = this.querySelector('#editPosterInput');
    if (inputEl) inputEl.value = '';
  }

  _downscalePoster(file) {
    return downscalePoster(file);
  }

  async _handlePosterSelect(file) {
    this._clearErrors('#editPosterError');
    if (!file) {
      this._posterSeq++;
      this._restoreExistingPosterPreview();
      return;
    }

    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!(config.imageExtensions || []).includes(ext)) {
      this._posterSeq++;
      this._restoreExistingPosterPreview();
      this._setFieldError('#editPosterError', 'فرمت تصویر نامعتبر است');
      showToast('فرمت تصویر نامعتبر است', 'error');
      return;
    }

    if (file.size > MAX_POSTER_BYTES) {
      this._posterSeq++;
      this._restoreExistingPosterPreview();
      this._setFieldError('#editPosterError', 'حجم فایل بیش از حد مجاز است (حداکثر ۳۰ مگابایت)');
      showToast('حجم فایل بیش از حد مجاز است (حداکثر ۳۰ مگابایت)', 'error');
      return;
    }

    const seq = ++this._posterSeq;
    try {
      const { dataUrl, bytes } = await this._downscalePoster(file);
      if (seq !== this._posterSeq || !this._movie) return;

      if (bytes > MAX_BACKEND_POSTER_BYTES) {
        this._restoreExistingPosterPreview();
        this._setFieldError('#editPosterError', 'تصویر پوستر خیلی بزرگ است (حداکثر ۸ مگابایت)');
        showToast('تصویر پوستر خیلی بزرگ است (حداکثر ۸ مگابایت)', 'error');
        return;
      }

      this._revokePosterObjectUrl();
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        try { this._posterObjectUrl = URL.createObjectURL(file); } catch { this._posterObjectUrl = null; }
      }
      this._posterFile = file;
      this._posterPreview = dataUrl;

      const imgEl = this.querySelector('#editPosterPreviewImg');
      if (imgEl) {
        imgEl.removeAttribute('data-poster-fallback');
        imgEl.setAttribute('data-poster-source', 'replacement');
        imgEl.src = dataUrl;
      }
      const nameEl = this.querySelector('#editPosterName');
      if (nameEl) nameEl.textContent = file.name;
      const hintEl = this.querySelector('#editPosterSizeHint');
      if (hintEl) hintEl.textContent = `حجم نهایی: ${Math.max(1, Math.round(bytes / 1024))} KB`;
      const resetBtn = this.querySelector('#editPosterResetBtn');
      if (resetBtn) resetBtn.hidden = false;
    } catch {
      if (seq !== this._posterSeq || !this._movie) return;
      this._restoreExistingPosterPreview();
      this._setFieldError('#editPosterError', 'تصویر پوستر قابل پردازش نیست');
      showToast('تصویر پوستر قابل پردازش نیست', 'error');
    }
  }

  _isValidGenreName(name) {
    if (!name || name.length > 60) return false;
    if (name === '.' || name === '..' || name.endsWith('.')) return false;
    if (/[/\\]/.test(name)) return false;
    if (WIN_RESERVED_GENRE.has(name.toUpperCase())) return false;
    for (let i = 0; i < name.length; i++) {
      const c = name.charCodeAt(i);
      if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return false;
    }
    return true;
  }

  _findGenreCheckbox(name) {
    const target = normalizeFa(name);
    const boxes = Array.from(this.querySelectorAll('#editGenres input[name="genres"]'));
    return boxes.find(cb =>
      cb.value === name || (target && normalizeFa(cb.value) === target)
    ) || null;
  }

  _handleAddGenre() {
    if (this._addingGenre) return;
    const input = this.querySelector('#editNewGenreInput');
    const btn = this.querySelector('#editGenreCreateBtn');
    if (!input) return;

    this._addingGenre = true;
    if (btn) btn.disabled = true;

    try {
      const name = (input.value || '').normalize('NFC').trim().replace(/\s+/g, ' ');
      if (!this._isValidGenreName(name)) {
        this._setFieldError('#editGenresError', 'نام ژانر نامعتبر است');
        showToast('نام ژانر نامعتبر است', 'error');
        return;
      }

      const existing = this._findGenreCheckbox(name);
      if (existing) {
        this._setFieldError('#editGenresError', 'این ژانر قبلاً وجود دارد');
        showToast('این ژانر قبلاً وجود دارد', 'error');
        return;
      }

      this._clearErrors('#editGenresError');

      const listEl = this.querySelector('#editGenreList') || this.querySelector('#editGenres .edit-genre-list');
      if (!listEl) return;

      const label = document.createElement('label');
      label.className = 'genre-checkbox';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'genres';
      checkbox.value = name;
      checkbox.checked = true;
      const span = document.createElement('span');
      span.className = 'genre-checkbox-label';
      span.textContent = name;
      label.appendChild(checkbox);
      label.appendChild(span);
      listEl.appendChild(label);

      if (!this._genres.includes(name)) {
        this._genres.push(name);
      }
      input.value = '';
    } finally {
      this._addingGenre = false;
      if (btn) btn.disabled = false;
    }
  }

  _clearErrors(only) {
    const scope = only ? [this.querySelector(only)].filter(Boolean)
      : [...this.querySelectorAll('.edit-form-error')];
    for (const el of scope) {
      el.hidden = true;
      el.textContent = '';
    }
  }

  _setFieldError(sel, msg) {
    const el = this.querySelector(sel);
    if (el) {
      el.textContent = msg;
      el.hidden = false;
      return;
    }
    this._setFormError(msg);
  }

  _setFormError(msg) {
    const el = this.querySelector('#editFormError');
    if (el) {
      el.textContent = msg;
      el.hidden = false;
    }
  }

  async _handleSubmit() {
    if (this._saving) return;
    const wasPosterInFlight = this._posterProcessingInFlight;
    if (this._posterProcessingPromise) {
      try { await this._posterProcessingPromise; } catch {}
    }
    if (!this._movie || this._saving) return;
    if (wasPosterInFlight) {
      const posterErrEl = this.querySelector('#editPosterError');
      if (posterErrEl && !posterErrEl.hidden && posterErrEl.textContent.trim()) {
        return;
      }
    }

    const isSeries = this._isSeries(this._movie);
    const isMovie = this._isMovie(this._movie);
    const isGame = this._isGame(this._movie);
    const meta = this._getTypeMeta(this._movie);
    let formData;
    if (isGame) {
      // Games: title + platforms only — the movie fields are hidden (E4)
      formData = {
        title: this.querySelector('#editTitle').value.trim(),
        platforms: [...this.querySelectorAll('#editPlatforms input[name="platforms"]:checked')]
          .map(b => b.value)
      };
    } else {
      formData = {
        title: this.querySelector('#editTitle').value.trim(),
        year: this.querySelector('#editYear').value ? parseInt(this.querySelector('#editYear').value) : null,
        imdbRating: this.querySelector('#editImdb').value ? parseFloat(this.querySelector('#editImdb').value) : null,
        plotSummary: this.querySelector('#editPlot').value.trim()
      };
      if (!isSeries) {
        const idInput = this.querySelector('#editId');
        formData.id = idInput ? idInput.value.trim() : '';
      }
      if (isMovie) {
        formData.genres = [...this.querySelectorAll('#editGenres input[name="genres"]:checked')]
          .map(b => b.value);
      }
    }

    // Client validation → inline field errors, BEFORE any confirm or request
    this._clearErrors();
    let invalid = false;
    if (!formData.title) {
      this._setFieldError('#editTitleError', `عنوان ${meta.noun} الزامی است`);
      invalid = true;
    }
    if (isGame && formData.platforms.length === 0) {
      this._setFieldError('#editPlatformsError', 'حداقل یک پلتفرم انتخاب کنید');
      invalid = true;
    }
    if (!isSeries && !isGame && !formData.id) {
      this._setFieldError('#editIdError', `شناسه/کد ${meta.noun} الزامی است`);
      invalid = true;
    }
    if (isMovie && formData.genres.length === 0) {
      this._setFieldError('#editGenresError', 'حداقل یک ژانر برای فیلم الزامی است');
      invalid = true;
    }
    if (invalid) return;

    // P6c E4: game edits skip the confirm when nothing is destroyed — a
    // rename has no destructive side effect (movie saves keep the Q3 merged
    // confirmation). Removing a platform deletes the poster copy in that
    // platform's folder, so it confirms first and names the platforms
    // (mirrors the genre-removal confirmation).
    if (isGame) {
      const currentPlatforms = new Set(this._movie.platforms || []);
      const nextPlatforms = new Set(formData.platforms || []);
      const removedPlatforms = [...currentPlatforms].filter(p => !nextPlatforms.has(p));
      if (removedPlatforms.length) {
        document.getElementById('confirmModal').show(
          `پلتفرم‌های حذف‌شده: ${removedPlatforms.join('، ')}\n` +
            'پوستر مربوط از پوشه آن پلتفرم حذف می‌شود.\n' +
            'آیا از ذخیره این تغییرات اطمینان دارید؟',
          'تأیید ذخیره تغییرات',
          () => this._performSave(formData)
        );
        return;
      }
      await this._performSave(formData);
      return;
    }

    // Q3: ONE merged confirmation — it names the genres that will be removed
    // (also serves as the save confirmation; D7 in-app dialog, no window.confirm)
    const current = new Set(this._movie.genres || []);
    const next = new Set(formData.genres || []);
    const removed = [...current].filter(g => !next.has(g));
    let message = 'آیا از ذخیره این تغییرات اطمینان دارید؟';
    if (removed.length) {
      message = `ژانرهای حذف‌شده: ${removed.join('، ')}\n` +
        'پوستر مربوط از پوشه آن ژانر حذف می‌شود.\n' +
        'آیا از ذخیره این تغییرات اطمینان دارید؟';
    }
    document.getElementById('confirmModal').show(
      message,
      'تأیید ذخیره تغییرات',
      () => this._performSave(formData)
    );
  }

  async _performSave(formData) {
    if (this._saving || !this._movie) return;
    this._saving = true;

    const isGame = this._isGame(this._movie);
    const meta = this._getTypeMeta(this._movie);
    const saveBtn = this.querySelector('#editSaveBtn');
    const btnText = saveBtn.querySelector('.btn-text');
    const btnLoading = saveBtn.querySelector('.btn-loading');

    saveBtn.disabled = true;
    btnText.style.display = 'none';
    btnLoading.style.display = 'inline';

    try {
      let body = formData;
      if (this._posterPreview) {
        body = { ...formData, poster: this._posterPreview };
      }
      // Q1: canonical by-uid URL for every type — poster rides the same PUT
      const url = `/api/movies/by-uid/${encodeURIComponent(this._movie.uid)}`;
      const resp = await api(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      let data = {};
      try { data = await resp.json(); } catch {}

      if (resp.ok && data.success) {
        showToast(`${meta.noun} با موفقیت بروزرسانی شد`, 'success');
        this.hide();
        await store.loadCatalog();
        // Games never ride the movie catalog fetch — refetch them explicitly (E4)
        if (isGame) await store.fetchGames();
      } else {
        this._showServerError(resp.status, data);
      }
    } catch {
      this._setFormError('خطا در اتصال به سرور');
      showToast('خطا در اتصال به سرور', 'error');
    } finally {
      this._saving = false;
      if (saveBtn) saveBtn.disabled = false;
      if (btnText) btnText.style.display = 'inline';
      if (btnLoading) btnLoading.style.display = 'none';
    }
  }

  /**
   * Q6: map the structured `code` to an inline slot; display the server's
   * Persian text verbatim. Unknown codes fall back to the form-level alert.
   */
  _showServerError(status, data) {
    const meta = this._getTypeMeta(this._movie);
    const code = data && data.code;
    const msg = (data && data.error) || `خطا در بروزرسانی ${meta.noun}`;
    const sel = code ? CODE_FIELD[code] : null;
    if (sel) {
      this._setFieldError(sel, msg);
    } else {
      this._setFormError(msg);
    }
  }

  /**
   * P6b E3: second-click confirmation (Q1, owner-approved) — nothing is
   * deleted before the confirm dialog. The message names the title and
   * promises recoverability from the trash (D6 soft delete). Games delete the
   * same way with game wording (P6c E4).
   */
  _handleDelete() {
    const m = this._movie;
    if (!m) return;
    const meta = this._getTypeMeta(m);
    const message = `«${m.title || ''}» حذف و به سطل زباله منتقل می‌شود.\n` +
      'از بخش «سطل زباله» در پنل مدیر قابل بازگردانی است.\n' +
      'آیا مطمئن هستید؟';
    document.getElementById('confirmModal').show(
      message,
      meta.deleteLabel,
      () => this._performDelete()
    );
  }

  async _performDelete() {
    const m = this._movie;
    if (!m) return;
    const isGame = this._isGame(m);
    const meta = this._getTypeMeta(m);
    try {
      const resp = await api(`/api/movies/by-uid/${encodeURIComponent(m.uid)}`, {
        method: 'DELETE'
      });
      let data = {};
      try { data = await resp.json(); } catch {}

      if (resp.ok && data.success) {
        showToast(`«${m.title}» به سطل زباله منتقل شد`, 'success');
        this.hide();
        document.dispatchEvent(new CustomEvent('trash-changed'));
        await store.loadCatalog();
        // Games never ride the movie catalog fetch — refetch them explicitly (E4)
        if (isGame) await store.fetchGames();
      } else {
        // Server's Persian error verbatim — modal stays open, movie stays put
        showToast((data && data.error) || `حذف ${meta.noun} ناموفق بود`, 'error');
      }
    } catch {
      showToast('خطا در اتصال به سرور', 'error');
    }
  }
}

customElements.define('edit-modal', EditModal);
