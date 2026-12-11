/**
 * OrderCard Component
 *
 * Displays order details in a modal/overlay view.
 * Shows complete movie list for a selected order.
 */

import { store } from '../store.js';
import { html, raw } from '../utils/html.js';
import { hasId } from '../utils/helpers.js';
import { trapFocus } from '../utils/dialog.js';

const VALID_PLATFORMS = ['PS4', 'PS5'];

function getValidPlatforms(movie) {
  if (!movie || movie.type !== 'Game' || !Array.isArray(movie.platforms)) {
    return [];
  }
  const set = new Set();
  for (const p of movie.platforms) {
    if (typeof p === 'string' && VALID_PLATFORMS.includes(p)) {
      set.add(p);
    }
  }
  return VALID_PLATFORMS.filter(p => set.has(p));
}

class OrderCard extends HTMLElement {
  constructor() {
    super();
    this._unsubscribe = null;
    this._releaseFocus = null;
    this._currentOrder = null;
    this._fallbackOrderId = null;
    this._wasAdmin = false;
  }

  connectedCallback() {
    this.render();
    this._wasAdmin = store.state.role === 'admin';
    this._unsubscribe = store.subscribe((state, changes) => {
      const keys = (changes && changes.keys) || [];
      const isAdmin = state.role === 'admin';
      if (keys.includes('role')) {
        const leftAdmin = this._wasAdmin && !isAdmin;
        this._wasAdmin = isAdmin;
        if (leftAdmin && this._releaseFocus) {
          this._hideOrder();
          return;
        }
      }
      if (!keys.length || keys.includes('selectedOrder')) {
        if (state.selectedOrder) {
          this._showOrder(state.selectedOrder);
        } else {
          this._hideOrder();
        }
      }
    }, ['selectedOrder', 'role']);
  }

  disconnectedCallback() {
    if (this._unsubscribe) this._unsubscribe();
    if (this._releaseFocus) {
      this._releaseFocus({ restoreFocus: false });
      this._releaseFocus = null;
    }
  }

  render() {
    this.innerHTML = html`
      <div class="order-detail-overlay" id="orderDetailOverlay" aria-hidden="true" inert>
        <div class="order-detail" role="dialog" aria-modal="true" aria-labelledby="orderDetailTitle">
          <div class="order-detail-header">
            <div class="order-detail-title" id="orderDetailTitle">سفارش</div>
            <button type="button" class="btn-icon order-detail-close modal-close" id="orderDetailClose" title="بستن" aria-label="بستن">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
          <div class="order-detail-meta" id="orderDetailMeta"></div>
          <div class="order-detail-section">
            <div class="order-detail-section-title">وضعیت سفارش</div>
            <div class="order-detail-chips" id="orderStatusChips">
              <button type="button" class="order-detail-chip" data-status="new" aria-pressed="false">جدید</button>
              <button type="button" class="order-detail-chip" data-status="preparing" aria-pressed="false">در حال آماده‌سازی</button>
              <button type="button" class="order-detail-chip" data-status="done" aria-pressed="false">انجام شده</button>
            </div>
          </div>
          <div class="order-detail-section">
            <div class="order-detail-section-title">اطلاعات مشتری</div>
            <label class="order-detail-field">
              <span>نام مشتری</span>
              <input type="text" id="orderCustomerName" maxlength="200" autocomplete="off">
            </label>
            <label class="order-detail-field">
              <span>یادداشت</span>
              <textarea id="orderNote" maxlength="200" rows="2"></textarea>
            </label>
            <button type="button" class="btn btn-sm btn-primary" id="orderInfoSaveBtn">ذخیره اطلاعات</button>
          </div>
          <div class="order-detail-section order-detail-actions">
            <button type="button" class="btn btn-sm btn-ghost" id="orderPrintBtn">چاپ سفارش</button>
            <button type="button" class="btn btn-sm btn-ghost" id="orderCsvBtn">خروجی CSV</button>
          </div>
          <div class="order-detail-movies" id="orderDetailMovies"></div>
        </div>
      </div>
    `;

    this._bindEvents();
  }

  _showOrder(order) {
    if (!order) return;

    const overlay = this.querySelector('#orderDetailOverlay');
    const title = this.querySelector('#orderDetailTitle');
    const meta = this.querySelector('#orderDetailMeta');
    const movies = this.querySelector('#orderDetailMovies');

    this._currentOrder = order;
    this._fallbackOrderId = order.id;

    if (title) {
      title.textContent = `سفارش ${order.number}`;
    }

    if (meta) {
      meta.innerHTML = html`
        <div class="order-detail-stat">
          <span class="order-detail-stat-label">تاریخ ایجاد:</span>
          <span class="order-detail-stat-value">${this._formatDate(order.createdAt)}</span>
        </div>
        <div class="order-detail-stat">
          <span class="order-detail-stat-label">ایجاد شده توسط:</span>
          <span class="order-detail-stat-value">${order.createdBy}</span>
        </div>
        <div class="order-detail-stat">
          <span class="order-detail-stat-label">تعداد فیلم‌ها:</span>
          <span class="order-detail-stat-value">${order.movies.length}</span>
        </div>
      `;
    }

    // P6d E5 — workflow controls: active status chip + prefilled info fields
    const nameInput = this.querySelector('#orderCustomerName');
    const noteInput = this.querySelector('#orderNote');
    if (nameInput) nameInput.value = order.customerName || '';
    if (noteInput) noteInput.value = order.note || '';
    const activeStatus = order.status || 'done';
    this.querySelectorAll('#orderStatusChips [data-status]').forEach(chip => {
      const active = chip.dataset.status === activeStatus;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });

    if (movies) {
      movies.innerHTML = order.movies.map(movie => {
        const platforms = getValidPlatforms(movie);
        const platformsHtml = platforms.length
          ? raw(platforms.map(p => html`<span class="platform-badge platform-badge--${p.toLowerCase()}">${p}</span>`).join(''))
          : '';
        return html`
          <div class="order-detail-movie">
            <img
              class="order-detail-movie-poster"
              src="${movie.poster}"
              alt=""
            />
            <div class="order-detail-movie-info">
              <div class="order-detail-movie-title">${movie.title}</div>
              <div class="order-detail-movie-meta">
                ${hasId(movie) ? raw(html`<span class="order-detail-movie-id">#${movie.id}</span>`) : ''}
                ${movie.year ? raw(html`<span>${movie.year}</span>`) : ''}
                ${movie.type ? raw(html`<span>${movie.type}</span>`) : ''}
                ${platformsHtml}
              </div>
            </div>
          </div>
        `;
      }).join('');
    }

    if (overlay) {
      overlay.removeAttribute('aria-hidden');
      overlay.removeAttribute('inert');
      overlay.classList.add('active');
    }
    if (!this._releaseFocus) {
      this._releaseFocus = trapFocus(this.querySelector('.order-detail'), {
        onClose: () => store.clearSelectedOrder(),
        fallbackFocus: () => this._resolveFallbackFocus()
      });
    }
  }

  _resolveFallbackFocus() {
    if (this._fallbackOrderId != null) {
      const targetId = String(this._fallbackOrderId);
      const btns = document.querySelectorAll('.order-view-btn[data-order-id]');
      for (const btn of btns) {
        if (btn.dataset.orderId === targetId) return btn;
      }
    }
    return document.querySelector('#orderStatusFilter') ||
      document.getElementById('adminPanelBtn') ||
      document.getElementById('loginBtn');
  }

  _hideOrder() {
    const overlay = this.querySelector('#orderDetailOverlay');
    if (overlay) {
      overlay.classList.remove('active');
      overlay.setAttribute('aria-hidden', 'true');
      overlay.setAttribute('inert', '');
    }
    this._currentOrder = null;
    if (this._releaseFocus) {
      this._releaseFocus();
      this._releaseFocus = null;
    }
  }

  _formatDate(isoString) {
    if (!isoString) return '—';
    try {
      const date = new Date(isoString);
      return date.toLocaleDateString('fa-IR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '—';
    }
  }

  _bindEvents() {
    const closeBtn = this.querySelector('#orderDetailClose');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        store.clearSelectedOrder();
      });
    }

    const overlay = this.querySelector('#orderDetailOverlay');
    if (overlay) {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          store.clearSelectedOrder();
        }
      });
    }

    // Delegated capture-phase error listener hides broken posters without per-open rebinding
    const moviesList = this.querySelector('#orderDetailMovies');
    if (moviesList) {
      moviesList.addEventListener('error', (e) => {
        if (e.target && e.target.classList && e.target.classList.contains('order-detail-movie-poster')) {
          e.target.style.display = 'none';
        }
      }, true);
    }

    // P6d E5 — status chips send orders:update-status for the open order
    this.querySelectorAll('#orderStatusChips [data-status]').forEach(chip => {
      chip.addEventListener('click', () => {
        const order = this._currentOrder;
        if (!order) return;
        store.updateOrderStatus(order.id, chip.dataset.status);
        this.querySelectorAll('#orderStatusChips [data-status]').forEach(c => {
          const active = c === chip;
          c.classList.toggle('active', active);
          c.setAttribute('aria-pressed', String(active));
        });
      });
    });

    const saveInfoBtn = this.querySelector('#orderInfoSaveBtn');
    if (saveInfoBtn) {
      saveInfoBtn.addEventListener('click', () => {
        const order = this._currentOrder;
        if (!order) return;
        const nameInput = this.querySelector('#orderCustomerName');
        const noteInput = this.querySelector('#orderNote');
        store.editOrderInfo(order.id, {
          customerName: nameInput ? nameInput.value : '',
          note: noteInput ? noteInput.value : ''
        });
      });
    }

    const printBtn = this.querySelector('#orderPrintBtn');
    if (printBtn) {
      printBtn.addEventListener('click', () => {
        if (this._currentOrder) store.printOrder(this._currentOrder);
      });
    }

    const csvBtn = this.querySelector('#orderCsvBtn');
    if (csvBtn) {
      csvBtn.addEventListener('click', () => {
        if (this._currentOrder) store.exportOrderCsv(this._currentOrder);
      });
    }
  }
}

customElements.define('order-card', OrderCard);
