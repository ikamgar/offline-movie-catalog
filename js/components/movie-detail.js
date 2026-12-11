/**
 * MovieDetail Component
 * Modal popup showing full movie details
 */

import { store, showToast } from '../store.js';
import { generatePosterPlaceholder, getBadge } from '../utils/helpers.js';
import { html, raw } from '../utils/html.js';
import { trapFocus } from '../utils/dialog.js';

class MovieDetail extends HTMLElement {
  constructor() {
    super();
    this._movie = null;
    this._lastMovieUid = null;
    this._releaseFocus = null;
    this._unsubscribe = null;
    this._lastRole = null;
  }

  disconnectedCallback() {
    this._teardownSubscription();
    if (this._releaseFocus) {
      this._releaseFocus({ restoreFocus: false });
      this._releaseFocus = null;
    }
  }

  _teardownSubscription() {
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  }

  _resolveFallbackFocus() {
    if (this._lastMovieUid != null) {
      const targetUid = String(this._lastMovieUid);
      const cards = document.querySelectorAll('movie-grid [data-uid]');
      for (const card of cards) {
        if (card.dataset.uid === targetUid) return card;
      }
    }
    return document.querySelector('search-bar .search-input') || document.getElementById('loginBtn');
  }

  show(movie) {
    if (!movie) return;
    this._movie = movie;
    this._lastMovieUid = movie.uid != null ? movie.uid : null;
    this._lastRole = store.role;
    this.classList.remove('hidden');
    this.render();
    this._teardownSubscription();
    this._unsubscribe = store.subscribe((_state, changes) => {
      if (!this._movie || this.classList.contains('hidden')) return;
      const keys = (changes && changes.keys) || [];
      if (keys.includes('role') && store.role !== this._lastRole) {
        this._lastRole = store.role;
        this.render();
        const dialog = this.querySelector('#detailModal');
        if (this._releaseFocus && dialog) {
          this._releaseFocus.updateContainer(dialog);
        }
        return;
      }
      if (keys.includes('selectedMovies')) {
        this._syncSelectButton();
      }
    }, ['selectedMovies', 'role']);
    const dialog = this.querySelector('#detailModal');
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

  hide() {
    this.classList.add('hidden');
    this._movie = null;
    this._teardownSubscription();
    if (this._releaseFocus) {
      this._releaseFocus();
      this._releaseFocus = null;
    }
  }

  _syncSelectButton() {
    const m = this._movie;
    if (!m) return;
    const selectBtn = this.querySelector('#detailSelect');
    if (!selectBtn) return;
    const isSelected = store.isSelected(m.uid);
    selectBtn.classList.toggle('selected', isSelected);
    selectBtn.setAttribute('aria-pressed', String(isSelected));
    selectBtn.textContent = isSelected ? '✓ انتخاب شده' : '+ افزودن به لیست';
  }

  render() {
    const m = this._movie;
    if (!m) return;

    const isSelected = store.isSelected(m.uid);
    const isAdmin = store.role === 'admin';
    const isGame = m.type === 'Game';

    const imdbRatingHtml = !isGame && m.imdbRating && m.imdbRating > 0 ? html`
      <div class="movie-detail-imdb">
        <span class="imdb-rating-badge">
          <span class="star">★</span> ${m.imdbRating}
        </span>
      </div>
    ` : '';

    const plotHtml = !isGame && m.plotSummary ? html`
      <div class="movie-detail-plot">
        <div class="movie-detail-plot-label">خلاصه داستان</div>
        <div class="movie-detail-plot-text">${m.plotSummary}</div>
      </div>
    ` : '';

    const typeLabel = isGame
      ? raw((m.platforms || []).map(p => html`<span class="platform-badge platform-badge--${p.toLowerCase()}">${p}</span>`).join(' '))
      : raw(html`<span class="movie-detail-type-text">${m.type === 'Movie' ? 'فیلم' : m.type === 'Series' ? 'سریال' : m.type === 'Animation' ? 'انیمیشن' : m.type === 'Iranian' ? 'ایرانی' : m.type || 'فیلم'}</span>`);

    const badgeConfig = !isGame ? getBadge(m) : null;
    const badgeHtml = badgeConfig && badgeConfig.text && m.type !== 'Series'
      ? html`<span class="movie-detail-badge ${badgeConfig.cls}">${badgeConfig.text}</span>`
      : '';

    const genresHtml = !isGame && m.genres && m.genres.length ? html`
      <div class="movie-detail-genres">
        ${raw(m.genres.map(g => html`<span class="movie-detail-genre genre-tag" data-genre="${g}">${g}</span>`).join(''))}
      </div>
    ` : '';

    // P6c E4: admin detail edits games too (owner decision — SELECT→EDIT)
    const actionButtons = isAdmin ? html`
      <div class="movie-detail-actions">
        <button type="button" class="btn btn-secondary" id="detailEdit">
          ${isGame ? 'ویرایش بازی' : 'ویرایش فیلم'}
        </button>
        ${!isGame && m.id !== null ? raw(html`
        <button type="button" class="btn btn-secondary" id="detailCopyId">
          کپی شناسه (#${m.id})
        </button>
        `) : ''}
      </div>
    ` : html`
      <div class="movie-detail-actions">
        <button type="button" class="btn btn-primary ${isSelected ? 'selected' : ''}" id="detailSelect" aria-pressed="${String(isSelected)}">
          ${isSelected ? '✓ انتخاب شده' : '+ افزودن به لیست'}
        </button>
        ${!isGame && m.id !== null ? raw(html`
        <button type="button" class="btn btn-secondary" id="detailCopyId">
          کپی شناسه (#${m.id})
        </button>
        `) : ''}
      </div>
    `;

    this.innerHTML = html`
      <div class="movie-detail-backdrop modal-backdrop" id="detailBackdrop">
        <div class="movie-detail modal" id="detailModal" role="dialog" aria-modal="true" aria-labelledby="detailTitle">
          <div class="movie-detail-poster-col">
            <img
              class="movie-detail-poster"
              src="${m.poster}"
              alt="${m.title}"
              id="detailPoster"
            />
          </div>
          <div class="movie-detail-body">
            <div class="movie-detail-header">
              <h2 class="movie-detail-title" id="detailTitle">${m.title}</h2>
              <button type="button" class="movie-detail-close modal-close" id="detailClose" title="بستن" aria-label="بستن">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
                </svg>
              </button>
            </div>
            <div class="movie-detail-meta">
              ${!isGame && m.id !== null ? raw(html`<span class="movie-detail-id">#${m.id}</span>`) : ''}
              ${!isGame && m.year ? raw(html`<span class="movie-detail-year">${m.year}</span>`) : ''}
              ${!isGame && (m.id !== null || m.year) ? raw('<span class="movie-detail-sep" aria-hidden="true">•</span>') : ''}
              ${raw(typeLabel)}
              ${raw(badgeHtml)}
            </div>
            ${raw(imdbRatingHtml)}
            ${raw(genresHtml)}
            ${raw(plotHtml)}
            ${raw(actionButtons)}
          </div>
        </div>
      </div>
    `;

    this.querySelector('#detailModal').addEventListener('click', (e) => e.stopPropagation());
    this.querySelector('#detailClose').addEventListener('click', () => this.hide());
    this.querySelector('#detailBackdrop').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.hide();
    });

    const posterImg = this.querySelector('#detailPoster');
    posterImg.addEventListener('error', () => {
      posterImg.src = generatePosterPlaceholder(m.title, m.id || m.title);
    });

    const editBtn = this.querySelector('#detailEdit');
    if (editBtn) {
      editBtn.addEventListener('click', () => {
        this.hide();
        if (document.activeElement && this.contains(document.activeElement)) {
          document.activeElement.blur();
        }
        this.dispatchEvent(new CustomEvent('movie-edit', {
          detail: { movie: m },
          bubbles: true,
          composed: true
        }));
      });
    }

    const selectBtn = this.querySelector('#detailSelect');
    if (selectBtn) {
      selectBtn.addEventListener('click', () => {
        store.toggleSelection(m.uid);
        this._syncSelectButton();
      });
    }

    this.querySelector('#detailCopyId')?.addEventListener('click', () => {
      if (m.id !== null) {
        navigator.clipboard.writeText(String(m.id)).then(() => {
          showToast(`شناسه #${m.id} کپی شد`, 'success');
        });
      }
    });
  }
}

customElements.define('movie-detail', MovieDetail);
