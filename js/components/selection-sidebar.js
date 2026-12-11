/**
 * SelectionSidebar Component
 * Selected Movies Queue — clean, minimal, ID-first design
 */

import { store, showToast } from '../store.js';
import { html, raw } from '../utils/html.js';

class SelectionSidebar extends HTMLElement {
  constructor() {
    super();
    this._unsubscribe = null;
    this._lastListSig = null;
    this._lastMediaMode = null;
  }

  connectedCallback() {
    this._lastMediaMode = store.state.mediaMode;
    this.render();
    this._unsubscribe = store.subscribe((state) => {
      if (state.mediaMode !== this._lastMediaMode) {
        this._lastMediaMode = state.mediaMode;
        this._lastListSig = null;
        this.render();
        return;
      }
      this._updateList(state.selectedMovies);
      this._updateCount(state.selectedMovies.length);
    }, ['mediaMode', 'selectedMovies']);
  }

  disconnectedCallback() {
    if (this._unsubscribe) this._unsubscribe();
    this._lastListSig = null;
  }

  render() {
    const { selectedMovies } = store.state;

    this.innerHTML = html`
      <div class="selection-header">
        <div class="selection-title">
          انتخاب‌شده‌ها
          <span class="selection-count-badge" id="selectionCount">${selectedMovies.length}</span>
        </div>
        <button type="button" class="btn-icon" id="closeSelection" title="بستن پنل" aria-label="بستن پنل">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
          </svg>
        </button>
      </div>
      <div class="selection-actions" id="selectionActions" style="${selectedMovies.length ? '' : 'display:none'}">
        <button type="button" class="btn btn-secondary btn-sm selection-action-btn" id="copySelectionBtn" title="کپی شناسه‌های انتخاب‌شده (Ctrl+Shift+C)" aria-label="کپی لیست انتخاب‌شده‌ها">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span>کپی</span>
        </button>
        <button type="button" class="btn btn-secondary btn-sm selection-action-btn" id="printSelectionBtn" title="چاپ لیست انتخاب‌شده‌ها" aria-label="چاپ لیست انتخاب‌شده‌ها">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>
          </svg>
          <span>چاپ</span>
        </button>
        <button type="button" class="btn btn-danger btn-sm selection-action-btn" id="clearAll" title="پاک کردن لیست" aria-label="پاک کردن لیست انتخاب‌شده‌ها">
          <span>پاک کردن لیست</span>
        </button>
      </div>
      <div class="selection-list" id="selectionList">
        ${raw(this._renderList(selectedMovies))}
      </div>
    `;

    this._lastListSig = selectedMovies.map(m => m.uid).join('|');
    this._bindEvents();
  }

  _renderItem(m) {
    const isGame = m.type === 'Game';
    return html`
      <div class="selection-item" data-uid="${m.uid}">
        <button
          type="button"
          class="selection-item-remove"
          data-action="remove"
          title="حذف"
          aria-label="حذف ${m.title} از لیست انتخاب"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
          </svg>
        </button>
        <button
          type="button"
          class="selection-item-detail"
          data-action="detail"
          aria-label="مشاهده جزئیات ${m.title}"
        >
          <img
            class="selection-item-poster"
            src="${m.poster}"
            alt=""
            id="sel-poster-${m.uid}"
          />
          <span class="selection-item-info">
            <span class="selection-item-title" title="${m.title}">${m.title}</span>
            ${isGame
              ? raw(html`<span class="selection-item-platforms">${raw((m.platforms || []).map(p => html`<span class="platform-badge platform-badge--${p.toLowerCase()}">${p}</span>`).join(' '))}</span>`)
              : raw(m.year ? html`<span class="selection-item-year">${m.year}</span>` : '')
            }
          </span>
          ${!isGame && m.id !== null ? raw(html`<span class="selection-item-id">#${m.id}</span>`) : ''}
        </button>
      </div>
    `;
  }

  _renderList(movies) {
    if (!movies.length) {
      const isGames = store.state.mediaMode === 'games';
      return html`
        <div class="selection-empty">
          <div class="selection-empty-icon">${isGames ? '🎮' : '📋'}</div>
          <div class="selection-empty-text">
            هنوز ${isGames ? 'بازی' : 'فیلمی'} انتخاب نشده است.<br>
            برای انتخاب ${isGames ? 'بازی' : 'فیلم'}، روی دکمه «انتخاب» در کارت ${isGames ? 'بازی' : 'فیلم'} کلیک کنید.
          </div>
        </div>
      `;
    }

    return movies.map(m => this._renderItem(m)).join('');
  }

  _bindPosterError(rootEl) {
    rootEl.querySelectorAll('.selection-item-poster').forEach(img => {
      if (img.dataset.boundError) return;
      img.dataset.boundError = '1';
      img.addEventListener('error', () => { img.style.display = 'none'; });
    });
  }

  _bindEvents() {
    this.querySelector('#copySelectionBtn')?.addEventListener('click', () => {
      store.copySelectedIds();
    });
    this.querySelector('#printSelectionBtn')?.addEventListener('click', () => {
      store.printSelectedIds();
    });
    this.querySelector('#clearAll')?.addEventListener('click', () => {
      store.clearSelection();
      showToast('لیست پاک شد', 'info');
    });
    this.querySelector('#closeSelection')?.addEventListener('click', () => {
      store.toggleSelectionSidebar();
    });

    this.querySelector('#selectionList')?.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-action="remove"]');
      if (removeBtn) {
        const item = removeBtn.closest('.selection-item');
        if (!item) return;
        const uid = item.dataset.uid;

        item.classList.add('removing');
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          store.deselect(uid);
        };
        item.addEventListener('animationend', finish, { once: true });
        // Timeout fallback — removal must not depend solely on animationend (C6)
        setTimeout(finish, 400);
        return;
      }

      const detailBtn = e.target.closest('[data-action="detail"]');
      if (detailBtn) {
        const item = detailBtn.closest('.selection-item');
        if (!item || item.classList.contains('removing')) return;
        const uid = item.dataset.uid;
        const movie = store.state.selectedMovies.find(m => String(m.uid) === String(uid)) ||
          store.getSelectedMovies().find(m => String(m.uid) === String(uid));
        if (movie) {
          this.dispatchEvent(new CustomEvent('movie-detail', {
            bubbles: true,
            detail: { movie }
          }));
        }
      }
    });

    this._bindPosterError(this);
  }

  _updateList(movies) {
    const sig = movies.map(m => m.uid).join('|');
    if (sig === this._lastListSig) return;
    this._lastListSig = sig;

    const list = this.querySelector('#selectionList');
    if (list) {
      if (!movies.length) {
        list.innerHTML = this._renderList(movies);
      } else {
        list.querySelector('.selection-empty')?.remove();
        const existingMap = new Map();
        list.querySelectorAll('.selection-item[data-uid]').forEach(el => {
          existingMap.set(String(el.dataset.uid), el);
        });
        const nextUids = new Set(movies.map(m => String(m.uid)));
        for (const [uid, el] of existingMap) {
          if (!nextUids.has(uid)) {
            el.remove();
            existingMap.delete(uid);
          }
        }
        movies.forEach((m, index) => {
          const uid = String(m.uid);
          let el = existingMap.get(uid);
          if (!el) {
            const temp = document.createElement('div');
            temp.innerHTML = this._renderItem(m);
            el = temp.firstElementChild;
            if (el) {
              this._bindPosterError(el);
            }
          }
          if (el) {
            const refNode = list.children[index] || null;
            if (refNode !== el) {
              list.insertBefore(el, refNode);
            }
          }
        });
      }
    }

    const actions = this.querySelector('#selectionActions');
    if (actions) actions.style.display = movies.length ? '' : 'none';
  }

  _updateCount(count) {
    const badge = this.querySelector('#selectionCount');
    if (badge) badge.textContent = count;
  }
}

customElements.define('selection-sidebar', SelectionSidebar);
