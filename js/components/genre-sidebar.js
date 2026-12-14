/**
 * GenreSidebar Component
 * Single-active category filter sidebar with media types + genres
 */

import { store } from '../store.js';
import { getGenreColor } from '../utils/helpers.js';
import { html, raw } from '../utils/html.js';

const MEDIA_TYPE_CATEGORIES = [
  { value: 'Animation', label: 'انیمیشن', icon: '🎬', color: '#10b981' },
  { value: 'Iranian', label: 'ایرانی', icon: '🇮🇷', color: '#14b8a6' },
  { value: 'Series', label: 'سریال', icon: '📺', color: '#64748b' },
];

const GAME_PLATFORM_CATEGORIES = [
  { value: 'PS4', label: 'PS4', icon: '🎮', color: '#0070D1' },
  { value: 'PS5', label: 'PS5', icon: '🎮', color: '#6E7B8C' },
];

class GenreSidebar extends HTMLElement {
  constructor() {
    super();
    this._unsubscribe = null;
    this._prevMovies = null;
    this._prevGenres = null;
    this._prevCategory = undefined;
  }

  connectedCallback() {
    this.render();
    this._unsubscribe = store.subscribe((state) => {
      const moviesChanged = state.movies !== this._prevMovies;
      const genresChanged = state.genres !== this._prevGenres;
      const categoryChanged = state.selectedCategory !== this._prevCategory;
      const mediaModeChanged = state.mediaMode !== this._prevMediaMode;
      const gamesChanged = state.games !== this._prevGames;

      this._prevMovies = state.movies;
      this._prevGenres = state.genres;
      this._prevCategory = state.selectedCategory;
      this._prevMediaMode = state.mediaMode;
      this._prevGames = state.games;

      if (moviesChanged || genresChanged || categoryChanged || mediaModeChanged || gamesChanged) {
        this.render();
      }
    }, ['movies', 'genres', 'selectedCategory', 'mediaMode', 'games']);
  }

  disconnectedCallback() {
    if (this._unsubscribe) this._unsubscribe();
    this._prevMovies = null;
    this._prevGenres = null;
    this._prevCategory = undefined;
    this._prevMediaMode = undefined;
    this._prevGames = null;
  }

  render() {
    const { genres, genreCounts, selectedCategory, movies, totalMovies, mediaMode, games, totalGames } = store.state;

    const typeCounts = {};
    for (const m of movies) {
      typeCounts[m.type] = (typeCounts[m.type] || 0) + 1;
    }

    const platformCounts = {};
    for (const g of games) {
      for (const p of (g.platforms || [])) {
        platformCounts[p] = (platformCounts[p] || 0) + 1;
      }
    }

    const isGames = mediaMode === 'games';
    const activeEl = document.activeElement;
    const hadFocusInList = Boolean(activeEl && this.contains(activeEl) && activeEl.closest('#genreList'));

    this.innerHTML = html`
      <div class="genre-sidebar-header">
        <span class="genre-sidebar-title">${isGames ? 'دسته‌بندی بازی‌ها' : 'دسته‌بندی‌ها'}</span>
        <span class="genre-sidebar-subtitle">${isGames ? 'انتخاب پلتفرم' : 'انتخاب فیلتر'}</span>
      </div>
      <div class="genre-sidebar-stats">
        <div class="genre-sidebar-stat">
          <span class="genre-sidebar-stat-label">${isGames ? 'تعداد کل بازی‌ها' : 'تعداد کل فیلم‌ها'}</span>
          <span class="genre-sidebar-stat-value">${isGames ? totalGames : totalMovies}</span>
        </div>
      </div>
      <div class="genre-list" id="genreList">
        ${isGames
          ? raw(this._renderGameCategories(GAME_PLATFORM_CATEGORIES, platformCounts, totalGames, selectedCategory))
          : raw(this._renderAllCategories(genres, genreCounts, typeCounts, totalMovies, selectedCategory))
        }
      </div>
    `;

    const genreList = this.querySelector('#genreList');
    const activateItem = (item, isCloseClick = false) => {
      if (!item) return;
      if (isCloseClick) {
        store.clearCategory();
        return;
      }
      const category = item.dataset.category || null;
      if (category) {
        store.selectCategory(category);
      } else {
        store.clearCategory();
      }
    };

    genreList.addEventListener('click', (e) => {
      const item = e.target.closest('.genre-item');
      if (!item) return;
      activateItem(item, Boolean(e.target.closest('.genre-item-close')));
    });

    genreList.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const item = e.target.closest('.genre-item');
      if (!item) return;
      e.preventDefault();
      activateItem(item, false);
    });

    if (hadFocusInList && (window.innerWidth > 900 || this.classList.contains('open'))) {
      const targetCat = selectedCategory || '';
      const nextFocus = Array.from(genreList.querySelectorAll('.genre-item'))
        .find((el) => (el.dataset.category || '') === targetCat);
      if (nextFocus) nextFocus.focus();
    }
  }

  _renderAllCategories(genres, genreCounts, typeCounts, totalMovies, selectedCategory) {
    const closeBtn = html`<span class="genre-item-close" title="پاک کردن فیلتر" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
      </svg>
    </span>`;

    const allActive = !selectedCategory;
    return html`
      <div class="genre-item${allActive ? ' active' : ''}" data-category="" role="button" tabindex="0" aria-pressed="${allActive ? 'true' : 'false'}">
        <span class="genre-item-color" style="background: var(--color-accent-primary)"></span>
        <span class="genre-item-name">همه فیلم‌ها</span>
        <span class="genre-item-count">${totalMovies}</span>
      </div>
      ${raw(MEDIA_TYPE_CATEGORIES.map(t => {
        const isActive = selectedCategory === t.value;
        return html`
        <div class="genre-item${isActive ? ' active' : ''}" data-category="${t.value}" role="button" tabindex="0" aria-pressed="${isActive ? 'true' : 'false'}">
          <span class="genre-item-color" style="background: ${t.color}"></span>
          <span class="genre-item-name">${t.icon} ${t.label}</span>
          <span class="genre-item-count">${typeCounts[t.value] || 0}</span>
          ${isActive ? raw(closeBtn) : ''}
        </div>`;
      }).join(''))}
      <div class="genre-separator"></div>
      ${raw(genres.map(g => {
        const isActive = selectedCategory === g;
        return html`
        <div class="genre-item${isActive ? ' active' : ''}" data-category="${g}" role="button" tabindex="0" aria-pressed="${isActive ? 'true' : 'false'}">
          <span class="genre-item-color" style="background: ${getGenreColor(g)}"></span>
          <span class="genre-item-name">${g}</span>
          <span class="genre-item-count">${genreCounts[g] || 0}</span>
          ${isActive ? raw(closeBtn) : ''}
        </div>`;
      }).join(''))}
    `;
  }

  _renderGameCategories(platforms, platformCounts, totalGames, selectedCategory) {
    const closeBtn = html`<span class="genre-item-close" title="پاک کردن فیلتر" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
      </svg>
    </span>`;

    const allActive = !selectedCategory;
    return html`
      <div class="genre-item${allActive ? ' active' : ''}" data-category="" role="button" tabindex="0" aria-pressed="${allActive ? 'true' : 'false'}">
        <span class="genre-item-color" style="background: #00d4ff"></span>
        <span class="genre-item-name">🎮 همه بازی‌ها</span>
        <span class="genre-item-count">${totalGames}</span>
      </div>
      ${raw(platforms.map(t => {
        const isActive = selectedCategory === t.value;
        return html`
        <div class="genre-item${isActive ? ' active' : ''}" data-category="${t.value}" role="button" tabindex="0" aria-pressed="${isActive ? 'true' : 'false'}">
          <span class="genre-item-color" style="background: ${t.color}"></span>
          <span class="genre-item-name">${t.icon} <span class="platform-label" dir="ltr">${t.label}</span></span>
          <span class="genre-item-count">${platformCounts[t.value] || 0}</span>
          ${isActive ? raw(closeBtn) : ''}
        </div>`;
      }).join(''))}
    `;
  }

}

customElements.define('genre-sidebar', GenreSidebar);
