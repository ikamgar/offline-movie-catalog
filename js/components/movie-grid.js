/**
 * MovieGrid Component
 * Grid display of movie cards with infinite scroll
 *
 * P4: rebuild only when the visible list (or viewMode/mediaMode/isLoading)
 * changes; selection toggles existing cards via a uid→element map;
 * select/edit/detail handled by event delegation on the grid.
 */

import { store } from '../store.js';
import { getGenreColor } from '../utils/helpers.js';
import { esc } from '../utils/html.js';
import './movie-card.js';

const CATEGORY_LABELS = {
  'Animation': 'انیمیشن',
  'Iranian': 'ایرانی',
  'Series': 'سریال',
  'Movie': 'فیلم‌ها',
  'Game': 'بازی‌ها',
  'PS4': 'PS4',
  'PS5': 'PS5',
};

const CATEGORY_COLORS = {
  'Movie': '#EF4444',
  'Series': '#F97316',
  'Iranian': '#22C55E',
  'Animation': '#FACC15',
  'Game': '#00d4ff',
  'PS4': '#0070D1',
  'PS5': '#6E7B8C',
};

const LIST_KEYS = [
  'filteredMovies',
  'viewMode',
  'mediaMode',
  'isLoading',
  'selectedCategory',
  'searchQuery',
  'totalMovies',
  'totalGames'
];
const STATE_KEYS = [...LIST_KEYS, 'selectedMovies', 'role'];

class MovieGrid extends HTMLElement {
  constructor() {
    super();
    this._unsubscribe = null;
    this._renderedCount = 0;
    this._batchSize = 40;
    this._isLoadingMore = false;
    this._cardMap = new Map();
    this._onClick = null;
    this._lastListSig = null;
    this._lastViewMode = null;
  }

  connectedCallback() {
    this.render();
    this._unsubscribe = store.subscribe((state, changes) => {
      const keys = changes && changes.keys;
      if (!keys) {
        this._renderGrid(state.filteredMovies, state.viewMode);
        this._updateCategoryBanner();
        return;
      }
      const listChanged = keys.some(k => LIST_KEYS.includes(k));
      const roleChanged = keys.includes('role');
      const selectionChanged = keys.includes('selectedMovies');
      if (listChanged) {
        this._renderGrid(state.filteredMovies, state.viewMode);
        this._updateCategoryBanner();
      } else if (roleChanged) {
        // role swaps select↔edit buttons — re-render existing cards only (keeps scroll)
        for (const card of this._cardMap.values()) {
          if (card.isConnected) card.render();
        }
      } else if (selectionChanged) {
        this._syncCardStates();
      }
    }, STATE_KEYS);
    this._setupInfiniteScroll();
    this._onClick = (e) => this._handleClick(e);
    this.addEventListener('click', this._onClick);
  }

  disconnectedCallback() {
    if (this._unsubscribe) this._unsubscribe();
    if (this._scrollObserver) this._scrollObserver.disconnect();
    if (this._onClick) {
      this.removeEventListener('click', this._onClick);
      this._onClick = null;
    }
    this._cardMap.clear();
  }

  render() {
    const { filteredMovies, viewMode, isLoading, selectedCategory } = store.state;
    const label = this._getCategoryLabel(selectedCategory);
    const color = this._getCategoryColor(selectedCategory);
    const bgColor = this._hexToRgba(color, 0.12);
    const countText = this._getResultCountText();
    const hasFilters = this._hasActiveFilters();
    const isList = viewMode === 'list';

    this.innerHTML = `
      <div class="category-banner" id="categoryBanner" style="--category-banner-tint:${bgColor}; border-bottom: 2px solid ${color};">
        <div class="catalog-toolbar-start">
          <span class="category-banner-dot" id="categoryBannerDot" style="background:${color};" aria-hidden="true"></span>
          <span class="category-banner-name" id="categoryBannerName" dir="${selectedCategory === 'PS4' || selectedCategory === 'PS5' ? 'ltr' : 'auto'}" style="color:${color};">${esc(label)}</span>
          <span class="catalog-result-count" id="catalogResultCount">${esc(countText)}</span>
          <button
            type="button"
            class="catalog-clear-filters-btn${hasFilters ? '' : ' hidden'}"
            id="clearCatalogFiltersBtn"
            ${hasFilters ? '' : 'hidden'}
            aria-label="پاک کردن فیلترها و جستجو"
            title="پاک کردن فیلترها و جستجو"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
            </svg>
            <span>پاک کردن فیلترها</span>
          </button>
        </div>
        <div class="catalog-toolbar-end">
          <div class="view-mode-toggle" role="group" aria-label="نحوه نمایش کاتالوگ">
            <button
              type="button"
              class="view-mode-btn${!isList ? ' active' : ''}"
              data-view-mode="grid"
              aria-pressed="${!isList ? 'true' : 'false'}"
              aria-label="نمای شبکه‌ای"
              title="نمای شبکه‌ای"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1"/>
                <rect x="14" y="3" width="7" height="7" rx="1"/>
                <rect x="14" y="14" width="7" height="7" rx="1"/>
                <rect x="3" y="14" width="7" height="7" rx="1"/>
              </svg>
              <span class="view-mode-btn-label">شبکه‌ای</span>
            </button>
            <button
              type="button"
              class="view-mode-btn${isList ? ' active' : ''}"
              data-view-mode="list"
              aria-pressed="${isList ? 'true' : 'false'}"
              aria-label="نمای فهرستی"
              title="نمای فهرستی"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="8" y1="6" x2="21" y2="6"/>
                <line x1="8" y1="12" x2="21" y2="12"/>
                <line x1="8" y1="18" x2="21" y2="18"/>
                <line x1="3" y1="6" x2="3.01" y2="6"/>
                <line x1="3" y1="12" x2="3.01" y2="12"/>
                <line x1="3" y1="18" x2="3.01" y2="18"/>
              </svg>
              <span class="view-mode-btn-label">فهرستی</span>
            </button>
          </div>
        </div>
      </div>
      <div class="movie-grid-container" id="gridContainer">
        <div class="movie-grid ${isList ? 'list-view' : ''}" id="movieGrid">
          ${isLoading ? this._renderLoading() : ''}
        </div>
        <div id="scrollSentinel" style="height:1px;"></div>
      </div>
    `;

    this._cardMap.clear();
    this._lastListSig = null;
    this._renderGrid(filteredMovies, viewMode);
    this._setupInfiniteScroll();
  }

  _renderGrid(movies, viewMode) {
    const grid = this.querySelector('#movieGrid');
    if (!grid) return;

    const sig = movies.map(m => m.uid).join('|');
    const sameList = sig === this._lastListSig &&
      this._cardMap.size > 0 &&
      this._cardMap.size === this._renderedCount;

    if (sameList) {
      if (viewMode !== this._lastViewMode) {
        this._lastViewMode = viewMode;
        grid.className = `movie-grid ${viewMode === 'list' ? 'list-view' : ''}`;
      }
      // Same visible list (e.g. catalog:changed reload or viewMode toggle) — keep DOM + scroll;
      // refresh only cards whose movie data actually changed.
      for (const movie of movies) {
        const card = this._cardMap.get(movie.uid);
        if (card && MovieGrid._movieNeedsUpdate(card.movie, movie)) {
          card.movie = movie;
        }
      }
      return;
    }

    this._lastListSig = sig;
    this._lastViewMode = viewMode;
    this._renderedCount = 0;
    this._cardMap.clear();
    grid.className = `movie-grid ${viewMode === 'list' ? 'list-view' : ''}`;
    grid.innerHTML = '';

    // New list (search/filter/category) intentionally scrolls to top (C3)
    this._scrollToTop();

    if (!movies.length) {
      grid.innerHTML = this._renderEmptyState();
      return;
    }

    this._appendBatch(movies);
  }

  _renderEmptyState() {
    const { mediaMode, totalMovies, totalGames, selectedCategory, searchQuery } = store.state;
    const isGames = mediaMode === 'games';
    const hasSearch = Boolean(searchQuery && searchQuery.trim());
    const hasCategory = Boolean(selectedCategory);

    let icon = isGames ? '🎮' : '🎬';
    let title = '';
    let description = '';
    let actionLabel = '';

    if (hasSearch) {
      icon = '🔍';
      title = 'نتیجه‌ای برای جستجوی شما یافت نشد';
      if (hasCategory) {
        const catLabel = this._getCategoryLabel(selectedCategory);
        description = `موردی مطابق با عبارت جستجوشده در «${catLabel}» پیدا نشد.`;
      } else {
        description = 'موردی مطابق با عبارت جستجوشده پیدا نشد.';
      }
      actionLabel = 'پاک کردن جستجو و فیلترها';
    } else if (hasCategory) {
      icon = isGames ? '🎮' : '📂';
      title = isGames ? 'بازی‌ای در این پلتفرم یافت نشد' : 'فیلمی در این دسته‌بندی یافت نشد';
      description = 'در حال حاضر موردی در این بخش وجود ندارد.';
      actionLabel = 'نمایش همه موارد';
    } else if (isGames && (totalGames || 0) === 0) {
      icon = '🎮';
      title = 'هنوز بازی‌ای در کاتالوگ ثبت نشده است';
      description = 'در حال حاضر هیچ بازی‌ای در پوشه بازی‌ها وجود ندارد.';
    } else if (!isGames && (totalMovies || 0) === 0) {
      icon = '🎬';
      title = 'کاتالوگ فیلم خالی است';
      description = 'هیچ فیلم یا سریالی در آرشیو یافت نشد.';
    } else {
      icon = isGames ? '🎮' : '🎬';
      title = isGames ? 'هنوز بازی‌ای در کاتالوگ ثبت نشده است' : 'کاتالوگ فیلم خالی است';
      description = isGames
        ? 'در حال حاضر هیچ بازی‌ای در پوشه بازی‌ها وجود ندارد.'
        : 'هیچ فیلم یا سریالی در آرشیو یافت نشد.';
    }

    const actionHtml = actionLabel ? `
      <div class="empty-state-actions">
        <button type="button" class="btn btn-secondary empty-state-reset-btn" data-action="clear-filters">
          ${esc(actionLabel)}
        </button>
      </div>
    ` : '';

    return `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <div class="empty-state-icon" aria-hidden="true">${icon}</div>
        <h3 class="empty-state-title">${esc(title)}</h3>
        <p class="empty-state-text">${esc(description)}</p>
        ${actionHtml}
      </div>
    `;
  }

  static _movieNeedsUpdate(a, b) {
    if (a === b) return false;
    if (!a || !b) return true;
    return a.title !== b.title ||
      a.year !== b.year ||
      a.id !== b.id ||
      a.poster !== b.poster ||
      a.type !== b.type ||
      a.imdbRating !== b.imdbRating ||
      a.plotSummary !== b.plotSummary ||
      (a.genres || []).join('|') !== (b.genres || []).join('|') ||
      (a.platforms || []).join('|') !== (b.platforms || []).join('|');
  }

  _scrollToTop() {
    let el = this.querySelector('#scrollSentinel');
    while (el && el !== document.documentElement) {
      const cs = getComputedStyle(el);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 5) {
        el.scrollTop = 0;
        return;
      }
      el = el.parentElement;
    }
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  }

  _appendBatch(movies) {
    const grid = this.querySelector('#movieGrid');
    if (!grid) return;

    const start = this._renderedCount;
    const end = Math.min(start + this._batchSize, movies.length);
    const fragment = document.createDocumentFragment();

    for (let i = start; i < end; i++) {
      const movie = movies[i];
      const card = document.createElement('movie-card');
      card.movie = movie;
      this._cardMap.set(movie.uid, card);
      fragment.appendChild(card);
    }

    grid.appendChild(fragment);
    this._renderedCount = end;
    this._isLoadingMore = false;
  }

  /** Toggle selected chrome on existing cards without touching the list (C3). */
  _syncCardStates() {
    for (const [uid, card] of this._cardMap) {
      if (card.isConnected) {
        card.syncSelected(store.isSelected(uid));
      }
    }
  }

  /** Event delegation for toolbar controls and card select / edit / open-detail (C4). */
  _handleClick(e) {
    const viewBtn = e.target.closest('[data-view-mode]');
    if (viewBtn && this.contains(viewBtn)) {
      e.preventDefault();
      const mode = viewBtn.dataset.viewMode;
      if (mode === 'grid' || mode === 'list') {
        store.setViewMode(mode);
      }
      return;
    }

    const clearBtn = e.target.closest('#clearCatalogFiltersBtn, [data-action="clear-filters"]');
    if (clearBtn && this.contains(clearBtn)) {
      e.preventDefault();
      store.clearCategory();
      store.setSearch('');
      return;
    }

    const card = e.target.closest('movie-card');
    if (!card || !this.contains(card) || !card.movie) return;

    const actionEl = e.target.closest('[data-action]');
    const action = actionEl ? actionEl.dataset.action : null;

    if (action === 'select') {
      e.stopPropagation();
      store.toggleSelection(card.movie.uid);
      return;
    }
    if (action === 'edit') {
      e.stopPropagation();
      const editModal = document.getElementById('editModal');
      if (editModal) editModal.show(card.movie);
      return;
    }

    this.dispatchEvent(new CustomEvent('movie-detail', {
      detail: { movie: card.movie },
      bubbles: true,
      composed: true
    }));
  }

  _setupInfiniteScroll() {
    if (this._scrollObserver) {
      this._scrollObserver.disconnect();
      this._scrollObserver = null;
    }
    const sentinel = this.querySelector('#scrollSentinel');
    if (!sentinel) return;

    this._scrollObserver = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !this._isLoadingMore) {
        const { filteredMovies } = store.state;
        if (this._renderedCount < filteredMovies.length) {
          this._isLoadingMore = true;
          requestAnimationFrame(() => this._appendBatch(filteredMovies));
        }
      }
    }, { rootMargin: '400px' });

    this._scrollObserver.observe(sentinel);
  }

  _renderLoading() {
    return `
      <div class="movie-grid" id="loadingGrid">
        ${Array(12).fill('').map(() => `
          <div class="movie-card">
            <div class="movie-card-poster-wrapper">
              <div class="skeleton" style="width:100%;height:100%;position:absolute;top:0;left:0;"></div>
            </div>
            <div class="movie-card-info">
              <div class="skeleton" style="height:16px;width:70%;margin-bottom:8px;"></div>
              <div class="skeleton" style="height:12px;width:50%;"></div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  _hasActiveFilters() {
    const { selectedCategory, searchQuery } = store.state;
    return Boolean(selectedCategory) || Boolean(searchQuery && searchQuery.trim());
  }

  _getResultCountText() {
    const { filteredMovies, mediaMode, totalMovies, totalGames } = store.state;
    const isGames = mediaMode === 'games';
    const unit = isGames ? 'بازی' : 'فیلم';
    const filteredCount = Array.isArray(filteredMovies) ? filteredMovies.length : 0;
    const totalCount = isGames ? (totalGames || 0) : (totalMovies || 0);
    const fmtFiltered = filteredCount.toLocaleString('fa-IR');
    const fmtTotal = totalCount.toLocaleString('fa-IR');

    if (this._hasActiveFilters() && totalCount > 0 && filteredCount !== totalCount) {
      return `${fmtFiltered} از ${fmtTotal} ${unit}`;
    }
    return `${fmtFiltered} ${unit}`;
  }

  _updateCategoryBanner() {
    const { selectedCategory, viewMode } = store.state;
    const banner = this.querySelector('#categoryBanner');
    const nameEl = this.querySelector('#categoryBannerName');
    const dotEl = this.querySelector('#categoryBannerDot');
    const countEl = this.querySelector('#catalogResultCount');
    const clearBtn = this.querySelector('#clearCatalogFiltersBtn');
    if (!banner || !nameEl) return;

    const label = this._getCategoryLabel(selectedCategory);
    const color = this._getCategoryColor(selectedCategory);
    const bgColor = this._hexToRgba(color, 0.12);

    nameEl.textContent = label;
    nameEl.setAttribute('dir', selectedCategory === 'PS4' || selectedCategory === 'PS5' ? 'ltr' : 'auto');
    nameEl.style.color = color;
    if (dotEl) dotEl.style.background = color;
    banner.style.setProperty('--category-banner-tint', bgColor);
    banner.style.borderBottomColor = color;

    if (countEl) {
      countEl.textContent = this._getResultCountText();
    }

    if (clearBtn) {
      const hasFilters = this._hasActiveFilters();
      clearBtn.classList.toggle('hidden', !hasFilters);
      clearBtn.hidden = !hasFilters;
    }

    const isList = viewMode === 'list';
    const gridBtn = this.querySelector('[data-view-mode="grid"]');
    const listBtn = this.querySelector('[data-view-mode="list"]');
    if (gridBtn) {
      gridBtn.classList.toggle('active', !isList);
      gridBtn.setAttribute('aria-pressed', String(!isList));
    }
    if (listBtn) {
      listBtn.classList.toggle('active', isList);
      listBtn.setAttribute('aria-pressed', String(isList));
    }
  }

  _getCategoryLabel(category) {
    if (!category) {
      return store.state.mediaMode === 'games' ? 'همه بازی‌ها' : 'همه فیلم‌ها';
    }
    return CATEGORY_LABELS[category] || category;
  }

  _getCategoryColor(category) {
    if (!category) {
      return store.state.mediaMode === 'games' ? '#00d4ff' : '#64748B';
    }
    return CATEGORY_COLORS[category] || getGenreColor(category);
  }

  _hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
}

customElements.define('movie-grid', MovieGrid);
