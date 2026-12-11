/**
 * App Component - Main Application Shell
 * Orchestrates all components, handles global keyboard shortcuts,
 * and manages the application lifecycle
 *
 * Changelog: realtime architecture update
 */

import { store, showToast } from './store.js';
import { config } from './config.js';
import { hasActiveDialog } from './utils/dialog.js';

/* ---- Import all Web Components ---- */
import './components/search-bar.js';
import './components/genre-sidebar.js';
import './components/movie-grid.js';
import './components/selection-sidebar.js';
import './components/movie-detail.js';
import './components/shortcuts-modal.js';
import './components/diagnostics-modal.js';
import './components/login-modal.js';
import './components/admin-panel.js';
import './components/confirm-modal.js';
import './components/edit-modal.js';
import './components/add-modal.js';

class App extends HTMLElement {
  constructor() {
    super();
    this._handleKeydown = this._handleKeydown.bind(this);
    this._onResize = this._handleResize.bind(this);
    this._genreDrawerOpen = false;
    this._adminDrawerOpen = false;
    this._adminDesktopCollapsed = false;
    this._drawerOpener = null;
    this._lastNarrowMode = typeof window !== 'undefined' ? window.innerWidth <= 900 : false;
  }

  async connectedCallback() {
    this.renderShell();
    await store.boot();
    const versionBadge = this.querySelector('#versionBadge');
    if (versionBadge && config.version) versionBadge.textContent = `v${config.version}`;
    if (window.innerWidth <= 900 && store.state.role !== 'admin' && store.state.selectionSidebarOpen) {
      store.toggleSelectionSidebar();
    }
    this._bindEvents();
    this._applyState(store.state);
    this._onKeydown = this._handleKeydown.bind(this);
    this._onMovieEdit = (e) => {
      const editModal = document.getElementById('editModal');
      if (editModal) editModal.show(e.detail.movie);
    };
    this._onMovieDetail = (e) => {
      this.querySelector('#movieDetail').show(e.detail.movie);
    };
    document.addEventListener('keydown', this._onKeydown);
    document.addEventListener('movie-edit', this._onMovieEdit);
    document.addEventListener('movie-detail', this._onMovieDetail);
    window.addEventListener('resize', this._onResize);
  }

  disconnectedCallback() {
    document.removeEventListener('keydown', this._onKeydown);
    document.removeEventListener('movie-edit', this._onMovieEdit);
    document.removeEventListener('movie-detail', this._onMovieDetail);
    window.removeEventListener('resize', this._onResize);
    if (this._storeUnsub) this._storeUnsub();
  }

  renderShell() {
    this.innerHTML = `
      <header class="app-header">
        <div class="app-logo" id="appLogo">
          <div class="app-logo-icon">🎬</div>
          <span class="app-logo-text">MovieCatalog</span>
          <span class="app-logo-badge" id="versionBadge"></span>
        </div>

        <div class="media-mode-toggle" id="mediaModeToggle">
          <button type="button" class="media-mode-btn active" data-mode="movies" title="فیلم‌ها">
            <span class="media-mode-icon">🎬</span>
            <span class="media-mode-label">فیلم‌ها</span>
          </button>
          <button type="button" class="media-mode-btn" data-mode="games" title="بازی‌ها">
            <span class="media-mode-icon">🎮</span>
            <span class="media-mode-label">بازی‌ها</span>
          </button>
        </div>

        <button type="button" class="btn-icon mobile-filter-btn" id="mobileFilterBtn" aria-label="دسته‌بندی‌ها و فیلترها" title="دسته‌بندی‌ها و فیلترها" aria-controls="genreSidebar" aria-expanded="false">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="14" y2="12"/><line x1="4" y1="18" x2="18" y2="18"/>
          </svg>
        </button>

        <div class="header-search" id="headerSearch">
          <search-bar></search-bar>
        </div>

        <!-- P8c G6 — visible to every role while the server reconciles -->
        <span class="header-sync hidden" id="syncIndicator">در حال بروزرسانی…</span>

        <div class="header-right">
          <div class="header-actions" id="headerActions">
            <button type="button" class="btn-icon header-drawer-btn" id="customerSelectionBtn" aria-label="انتخاب‌های من، تعداد: 0" title="انتخاب‌های من، تعداد: 0 (Ctrl+B)" aria-controls="selectionSidebar">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
              </svg>
              <span class="header-badge hidden" id="customerSelectionCount">0</span>
            </button>
            <button type="button" class="btn-icon header-drawer-btn hidden" id="adminPanelBtn" aria-label="پنل مدیر، تعداد انتخاب‌های مشتری: 0" title="پنل مدیر، تعداد انتخاب‌های مشتری: 0" aria-controls="adminPanel">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
              </svg>
              <span class="header-badge hidden" id="selectionBadge" title="انتخاب‌های مشتری">0</span>
            </button>
            <button type="button" class="btn-icon hidden" id="rescanBtn" aria-label="بروزرسانی کتابخانه" title="بروزرسانی کتابخانه">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/>
                <path d="M21 3v5h-5"/>
              </svg>
            </button>
            <button type="button" class="btn-icon hidden" id="diagnosticsBtn" aria-label="وضعیت سیستم" title="وضعیت سیستم">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/>
                <path d="M12 16v-4"/><path d="M12 8h.01"/>
              </svg>
            </button>
            <button type="button" class="btn-icon" id="shortcutsBtn" aria-label="میانبرهای صفحه‌کلید" title="میانبرهای صفحه‌کلید (?)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
            </button>
            <button type="button" class="theme-toggle" id="toggleTheme" aria-label="تغییر حالت نمایش" title="تغییر حالت نمایش (Ctrl+Shift+D)">
              <span class="theme-toggle-icon moon">🌙</span>
              <span class="theme-toggle-icon sun">☀️</span>
            </button>
          </div>
          <button type="button" class="btn btn-sm btn-ghost header-login-btn" id="loginBtn" title="ورود مدیر">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>
            </svg>
            <span>ورود مدیر</span>
          </button>
        </div>
      </header>

      <div class="app-body">
        <div class="overlay" id="overlay"></div>
        <selection-sidebar id="selectionSidebar" aria-label="لیست انتخاب‌شده‌ها"></selection-sidebar>
        <admin-panel id="adminPanel" class="hidden" aria-label="پنل مدیر"></admin-panel>
        <main class="main-content" id="mainContent">
          <movie-grid id="movieGrid"></movie-grid>
        </main>
        <genre-sidebar id="genreSidebar" aria-label="دسته‌بندی‌ها و فیلترها"></genre-sidebar>
      </div>

      <footer class="app-footer">
        <div class="app-footer-content">
          <span>Designed &amp; Developed by</span>
          <strong>Ali Kamgar</strong>
        </div>
      </footer>

      <movie-detail id="movieDetail"></movie-detail>
      <edit-modal id="editModal" class="hidden"></edit-modal>
      <add-modal id="addModal" class="hidden"></add-modal>
      <shortcuts-modal id="shortcutsModal"></shortcuts-modal>
      <diagnostics-modal id="diagnosticsModal"></diagnostics-modal>
      <login-modal id="loginModal"></login-modal>
      <confirm-modal id="confirmModal"></confirm-modal>
    `;
  }

  _bindEvents() {
    /* Theme toggle */
    this.querySelector('#toggleTheme').addEventListener('click', () => {
      store.toggleTheme();
    });

    /* Shortcuts modal trigger */
    this.querySelector('#shortcutsBtn').addEventListener('click', () => {
      this.querySelector('#shortcutsModal').show();
    });

    /* Mobile genre filter drawer trigger */
    this.querySelector('#mobileFilterBtn').addEventListener('click', (e) => {
      this._toggleGenreDrawer(e.currentTarget);
    });

    /* Customer selection sidebar trigger */
    this.querySelector('#customerSelectionBtn').addEventListener('click', (e) => {
      this._toggleCustomerSelectionDrawer(e.currentTarget);
    });

    /* Admin panel drawer trigger (mobile/tablet) */
    this.querySelector('#adminPanelBtn').addEventListener('click', (e) => {
      this._toggleAdminDrawer(e.currentTarget);
    });

    /* Close genre drawer automatically after picking a category on narrow screens */
    this.querySelector('#genreSidebar').addEventListener('click', (e) => {
      if (window.innerWidth <= 900 && this._genreDrawerOpen && e.target.closest('.genre-item')) {
        this.closeActiveDrawer({ restoreFocus: false });
      }
    });

    /* Media mode toggle (Movies / Games) */
    this.querySelector('#mediaModeToggle').addEventListener('click', async (e) => {
      const btn = e.target.closest('.media-mode-btn');
      if (!btn) return;
      const mode = btn.dataset.mode;
      if (mode) {
        await store.setMediaMode(mode);
        this._applyMediaMode(store.state.mediaMode);
      }
    });

    /* Rescan / Refresh catalog from disk */
    this.querySelector('#rescanBtn').addEventListener('click', async () => {
      const btn = this.querySelector('#rescanBtn');
      btn.classList.add('spinning');
      await store.rescan();
      btn.classList.remove('spinning');
    });

    /* Diagnostics modal */
    this.querySelector('#diagnosticsBtn').addEventListener('click', () => {
      this.querySelector('#diagnosticsModal').show();
    });

    /* Login button */
    this.querySelector('#loginBtn').addEventListener('click', () => {
      const { role } = store.state;
      if (role === 'admin') {
        // Show confirmation dialog before logout
        this.querySelector('#confirmModal').show(
          'آیا از خروج از حالت مدیر مطمئن هستید؟',
          'تأیید خروج',
          () => {
            // Confirmed - proceed with logout
            store.logout();
          }
        );
      } else {
        this.querySelector('#loginModal').show();
      }
    });

    /* Overlay click closes active drawer on narrow viewports */
    this.querySelector('#overlay').addEventListener('click', () => {
      this.closeActiveDrawer({ restoreFocus: true });
    });

    /* Subscribe to state changes for sidebar visibility and role */
    this._storeUnsub = store.subscribe((state, changes) => {
      const keys = changes && Array.isArray(changes.keys) ? changes.keys : null;
      if (!keys) {
        this._applyState(state);
        return;
      }

      const roleChanged = keys.includes('role');
      const sidebarChanged = keys.includes('selectionSidebarOpen');
      const mediaModeChanged = keys.includes('mediaMode');
      const adminSelectionChanged = keys.includes('adminSelection');
      const selectedMoviesChanged = keys.includes('selectedMovies');
      const scanningChanged = keys.includes('scanning');

      const sidebarClosed = sidebarChanged && !state.selectionSidebarOpen;
      if (sidebarChanged && state.selectionSidebarOpen) {
        this._genreDrawerOpen = false;
        this._adminDrawerOpen = false;
      }
      if (roleChanged && state.role !== 'admin') {
        this._adminDrawerOpen = false;
        this._adminDesktopCollapsed = false;
      }

      if (roleChanged) {
        this._applyRoleState(state);
      }
      if (roleChanged || sidebarChanged) {
        this._applySidebarState();
      }
      if (mediaModeChanged) {
        this._applyMediaMode(state.mediaMode);
      }
      if (adminSelectionChanged || roleChanged) {
        this._updateSelectionBadge(state);
      }
      if (selectedMoviesChanged || roleChanged) {
        this._updateCustomerSelectionCount(state);
      }
      if (scanningChanged) {
        this._updateSyncIndicator(state);
      }

      if (sidebarClosed && state.role !== 'admin') {
        if (!this._drawerOpener) {
          this._drawerOpener = this.querySelector('#customerSelectionBtn');
        }
        this._restoreDrawerFocus();
      }
    }, ['selectionSidebarOpen', 'role', 'mediaMode', 'adminSelection', 'selectedMovies', 'scanning']);
  }

  _applyState(state) {
    this._applySidebarState();
    this._applyRoleState(state);
    this._applyMediaMode(state.mediaMode);
    this._updateSelectionBadge(state);
    this._updateCustomerSelectionCount(state);
    this._updateSyncIndicator(state);
  }

  _handleResize() {
    const isNarrow = window.innerWidth <= 900;
    if (isNarrow !== this._lastNarrowMode) {
      this._lastNarrowMode = isNarrow;
      if (!isNarrow) {
        this._genreDrawerOpen = false;
        this._adminDrawerOpen = false;
      } else if (store.state.role !== 'admin' && store.state.selectionSidebarOpen) {
        store.toggleSelectionSidebar();
      }
    }
    this._applySidebarState();
  }

  _toggleGenreDrawer(triggerEl = null) {
    const next = !this._genreDrawerOpen;
    if (next) {
      this._drawerOpener = triggerEl || document.activeElement;
      if (store.state.role !== 'admin' && store.state.selectionSidebarOpen && window.innerWidth <= 900) {
        store.toggleSelectionSidebar();
      }
      this._adminDrawerOpen = false;
      this._genreDrawerOpen = true;
      this._applySidebarState();
    } else {
      this.closeActiveDrawer({ restoreFocus: true });
    }
  }

  _toggleCustomerSelectionDrawer(triggerEl = null) {
    if (store.state.role === 'admin') return;
    const next = !store.state.selectionSidebarOpen;
    if (next) {
      this._drawerOpener = triggerEl || document.activeElement;
      this._genreDrawerOpen = false;
      this._adminDrawerOpen = false;
      store.toggleSelectionSidebar();
    } else {
      store.toggleSelectionSidebar();
      this._restoreDrawerFocus();
    }
  }

  _toggleAdminDrawer(triggerEl = null) {
    if (store.state.role !== 'admin') return;
    if (window.innerWidth > 900) {
      this._adminDesktopCollapsed = !this._adminDesktopCollapsed;
      this._applySidebarState();
      return;
    }
    const next = !this._adminDrawerOpen;
    if (next) {
      this._drawerOpener = triggerEl || this.querySelector('#adminPanelBtn') || document.activeElement;
      this._genreDrawerOpen = false;
      this._adminDrawerOpen = true;
      this._applySidebarState();
    } else {
      this.closeActiveDrawer({ restoreFocus: true });
    }
  }

  closeAdminDrawer({ restoreFocus = true } = {}) {
    if (store.state.role !== 'admin') return false;
    if (window.innerWidth <= 900) {
      return this.closeActiveDrawer({ restoreFocus });
    }
    this._adminDesktopCollapsed = true;
    this._applySidebarState();
    if (restoreFocus) {
      const adminBtn = this.querySelector('#adminPanelBtn');
      if (adminBtn && !adminBtn.classList.contains('hidden')) {
        adminBtn.focus();
      }
    }
    return true;
  }

  _hasActiveDrawer() {
    if (window.innerWidth > 900) return false;
    const isAdmin = store.state.role === 'admin';
    return (
      this._genreDrawerOpen ||
      (isAdmin && this._adminDrawerOpen) ||
      (!isAdmin && store.state.selectionSidebarOpen)
    );
  }

  closeActiveDrawer({ restoreFocus = true } = {}) {
    let closed = false;
    let fallbackFocusEl = null;
    if (this._genreDrawerOpen) {
      this._genreDrawerOpen = false;
      fallbackFocusEl = this.querySelector('#mobileFilterBtn');
      closed = true;
    }
    if (this._adminDrawerOpen) {
      this._adminDrawerOpen = false;
      fallbackFocusEl = this.querySelector('#adminPanelBtn');
      closed = true;
    }
    if (window.innerWidth <= 900 && store.state.role !== 'admin' && store.state.selectionSidebarOpen) {
      store.toggleSelectionSidebar();
      fallbackFocusEl = this.querySelector('#customerSelectionBtn');
      closed = true;
    }
    this._applySidebarState();
    if (closed && restoreFocus) {
      this._restoreDrawerFocus(fallbackFocusEl);
    }
    return closed;
  }

  _restoreDrawerFocus(fallbackEl = null) {
    const opener = this._drawerOpener || fallbackEl;
    this._drawerOpener = null;
    if (opener && typeof opener.focus === 'function' && document.contains(opener)) {
      opener.focus();
    }
  }

  _isAnyModalOpen() {
    if (hasActiveDialog()) return true;
    const loginOpen = this.querySelector('login-modal')?.classList.contains('open');
    const confirmOpen = this.querySelector('confirm-modal')?.classList.contains('open');
    const editOpen = !this.querySelector('edit-modal')?.classList.contains('hidden');
    const addOpen = !this.querySelector('add-modal')?.classList.contains('hidden');
    const detailOpen = Boolean(this.querySelector('movie-detail [role="dialog"]')) &&
      !this.querySelector('movie-detail')?.classList.contains('hidden');
    const shortcutsOpen = !this.querySelector('shortcuts-modal')?.classList.contains('hidden');
    const diagOpen = Boolean(this.querySelector('diagnostics-modal [role="dialog"]')) &&
      !this.querySelector('diagnostics-modal')?.classList.contains('hidden');
    const orderDetailOpen = Boolean(document.querySelector('.order-detail-overlay.active'));
    const changePwEl = document.getElementById('changePasswordOverlay');
    const changePwOpen = Boolean(changePwEl && changePwEl.style.display !== 'none');
    return Boolean(
      loginOpen || confirmOpen || editOpen || addOpen ||
      detailOpen || shortcutsOpen || diagOpen || orderDetailOpen || changePwOpen
    );
  }

  /**
   * P8c G6 — subtle header hint while the server's background reconcile
   * runs (meta.scanning). Shown to every role, including customers on a
   * cold start; clears when the catalog reloads with scanning=false.
   *
   * @param {object} state
   */
  _updateSyncIndicator(state) {
    const el = this.querySelector('#syncIndicator');
    if (!el) return;
    el.classList.toggle('hidden', !state.scanning);
  }

  /**
   * Manager header badge — count of items in the live customer selection
   * (P6d E5). Hidden when the count is 0; only visible inside the admin
   * header.
   *
   * @param {object} state
   */
  _updateSelectionBadge(state) {
    const count = Array.isArray(state.adminSelection) ? state.adminSelection.length : 0;
    const badge = this.querySelector('#selectionBadge');
    if (badge) {
      badge.textContent = String(count);
      badge.classList.toggle('hidden', count === 0);
    }
    const adminPanelBtn = this.querySelector('#adminPanelBtn');
    if (adminPanelBtn) {
      const label = `پنل مدیر، تعداد انتخاب‌های مشتری: ${count}`;
      adminPanelBtn.setAttribute('aria-label', label);
      adminPanelBtn.title = label;
    }
  }

  /**
   * Customer header badge — count of items in the customer's own selection.
   *
   * @param {object} state
   */
  _updateCustomerSelectionCount(state) {
    const count = Array.isArray(state.selectedMovies) ? state.selectedMovies.length : 0;
    const badge = this.querySelector('#customerSelectionCount');
    if (badge) {
      badge.textContent = String(count);
      badge.classList.toggle('hidden', count === 0);
    }
    const customerSelectionBtn = this.querySelector('#customerSelectionBtn');
    if (customerSelectionBtn) {
      const label = `انتخاب‌های من، تعداد: ${count}`;
      customerSelectionBtn.setAttribute('aria-label', label);
      customerSelectionBtn.title = `${label} (Ctrl+B)`;
    }
  }

  _applyMediaMode(mediaMode) {
    const isGames = mediaMode === 'games';
    document.documentElement.setAttribute('data-gaming', isGames ? 'true' : 'false');

    const toggle = this.querySelector('#mediaModeToggle');
    if (toggle) {
      toggle.querySelectorAll('.media-mode-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === mediaMode);
      });
    }

    // Update logo icon
    const logoIcon = this.querySelector('.app-logo-icon');
    if (logoIcon) {
      logoIcon.textContent = isGames ? '🎮' : '🎬';
    }
  }

  /**
   * Apply UI state based on authentication role.
   * Single source of truth: store.state.role
   *
   * Guest/Customer mode:
   *   - Logo, theme toggle, shortcuts button, customer selection trigger: visible
   *   - Admin actions (#rescanBtn, #diagnosticsBtn, #adminPanelBtn): hidden
   *   - Search bar: expanded (customer-only style)
   *   - Login button: visible
   *   - Selection sidebar: visible
   *   - Admin panel: hidden
   *
   * Admin/Manager mode:
   *   - Logo, admin actions, theme toggle, shortcuts button: visible
   *   - Customer selection trigger: hidden
   *   - Search bar: normal size
   *   - Logout button: visible (login button transforms into logout)
   *   - Selection sidebar: hidden
   *   - Admin panel: visible
   */
  _applyRoleState(state) {
    const { role } = state;
    const isAdmin = role === 'admin';

    // Elements - with null checks for safety
    const appLogo = this.querySelector('#appLogo');
    const headerActions = this.querySelector('#headerActions');
    const rescanBtn = this.querySelector('#rescanBtn');
    const diagnosticsBtn = this.querySelector('#diagnosticsBtn');
    const adminPanelBtn = this.querySelector('#adminPanelBtn');
    const customerSelectionBtn = this.querySelector('#customerSelectionBtn');
    const headerSearch = this.querySelector('#headerSearch');
    const loginBtn = this.querySelector('#loginBtn');
    const selectionSidebar = this.querySelector('#selectionSidebar');
    const adminPanel = this.querySelector('#adminPanel');

    // ── Header visibility (Phase 2: customer-safe controls remain visible) ──
    if (appLogo) appLogo.classList.remove('hidden');
    if (headerActions) headerActions.classList.remove('hidden');
    if (rescanBtn) rescanBtn.classList.toggle('hidden', !isAdmin);
    if (diagnosticsBtn) diagnosticsBtn.classList.toggle('hidden', !isAdmin);
    if (adminPanelBtn) adminPanelBtn.classList.toggle('hidden', !isAdmin);
    if (customerSelectionBtn) customerSelectionBtn.classList.toggle('hidden', isAdmin);
    if (headerSearch) headerSearch.classList.toggle('customer-only', !isAdmin);

    // ── Login/Logout button ──
    // The same button serves as login (guest) or logout (admin).
    // It is ALWAYS visible — never hidden.
    if (loginBtn) {
      loginBtn.classList.remove('hidden'); // Always visible

      if (isAdmin) {
        loginBtn.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
          </svg>
          <span>خروج مدیر</span>
        `;
        loginBtn.title = 'خروج از حالت مدیر';
        loginBtn.classList.add('admin-active');
      } else {
        loginBtn.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>
          </svg>
          <span>ورود مدیر</span>
        `;
        loginBtn.title = 'ورود مدیر';
        loginBtn.classList.remove('admin-active');
      }
    }

    // ── Body panels ──
    if (selectionSidebar) selectionSidebar.classList.toggle('hidden', isAdmin);
    if (adminPanel) adminPanel.classList.toggle('hidden', !isAdmin);
  }

  _applySidebarState() {
    const { selectionSidebarOpen, role } = store.state;
    const isAdmin = role === 'admin';
    const isNarrow = window.innerWidth <= 900;

    const selectionSidebar = this.querySelector('#selectionSidebar');
    const genreSidebar = this.querySelector('#genreSidebar');
    const adminPanel = this.querySelector('#adminPanel');
    const overlay = this.querySelector('#overlay');

    const mobileFilterBtn = this.querySelector('#mobileFilterBtn');
    const customerSelectionBtn = this.querySelector('#customerSelectionBtn');
    const adminPanelBtn = this.querySelector('#adminPanelBtn');

    if (selectionSidebar) {
      selectionSidebar.classList.toggle('collapsed', !selectionSidebarOpen);
      selectionSidebar.classList.toggle('open', isNarrow && !isAdmin && selectionSidebarOpen);
    }

    if (genreSidebar) {
      genreSidebar.classList.toggle('open', isNarrow && this._genreDrawerOpen);
    }

    if (adminPanel) {
      adminPanel.classList.toggle('collapsed', !isNarrow && isAdmin && Boolean(this._adminDesktopCollapsed));
      adminPanel.classList.toggle('open', isNarrow && isAdmin && this._adminDrawerOpen);
    }

    const anyDrawerOpen = isNarrow && (
      this._genreDrawerOpen ||
      (isAdmin && this._adminDrawerOpen) ||
      (!isAdmin && selectionSidebarOpen)
    );

    if (overlay) {
      overlay.classList.toggle('active', anyDrawerOpen);
    }

    if (mobileFilterBtn) {
      if (isNarrow) {
        const genreExpanded = Boolean(this._genreDrawerOpen);
        mobileFilterBtn.setAttribute('aria-expanded', String(genreExpanded));
        mobileFilterBtn.classList.toggle('active', genreExpanded);
      } else {
        mobileFilterBtn.removeAttribute('aria-expanded');
        mobileFilterBtn.classList.remove('active');
      }
    }

    if (customerSelectionBtn) {
      const selExpanded = Boolean(!isAdmin && selectionSidebarOpen);
      customerSelectionBtn.setAttribute('aria-expanded', String(selExpanded));
      customerSelectionBtn.classList.toggle('active', selExpanded);
    }

    if (adminPanelBtn) {
      if (isNarrow) {
        const adminExpanded = Boolean(isAdmin && this._adminDrawerOpen);
        adminPanelBtn.setAttribute('aria-expanded', String(adminExpanded));
        adminPanelBtn.classList.toggle('active', adminExpanded);
      } else {
        const adminExpanded = Boolean(isAdmin && !this._adminDesktopCollapsed);
        adminPanelBtn.setAttribute('aria-expanded', String(adminExpanded));
        adminPanelBtn.classList.toggle('active', adminExpanded);
      }
    }
  }

  _handleKeydown(e) {
    /* Escape: Close active responsive drawer when no modal or focused search input has priority */
    if (e.key === 'Escape') {
      if (this._isAnyModalOpen()) return;
      const activeEl = document.activeElement;
      if (activeEl && activeEl.classList && activeEl.classList.contains('search-input') && activeEl.value) {
        return;
      }
      if (this._hasActiveDrawer()) {
        e.preventDefault();
        this.closeActiveDrawer({ restoreFocus: true });
        return;
      }
    }

    /* Ctrl+Shift+D: Toggle theme */
    if (e.ctrlKey && e.shiftKey && e.key === 'D') {
      e.preventDefault();
      store.toggleTheme();
      showToast(`حالت نمایش به ${store.state.theme === 'dark' ? 'تاریک' : 'روشن'} تغییر کرد`, 'info');
    }

    /* Ctrl+Shift+C: Copy selected IDs (customer mode only) */
    if (e.ctrlKey && e.shiftKey && e.key === 'C') {
      if (this._isAnyModalOpen()) return;
      e.preventDefault();
      if (store.state.role !== 'admin' && store.state.selectedMovies.length) {
        store.copySelectedIds();
      }
    }

    /* Ctrl+B: Toggle the role-appropriate side panel (FE-15 / P5-AUDIT-07) */
    if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
      if (this._isAnyModalOpen()) return;
      e.preventDefault();
      if (store.state.role === 'admin') {
        this._toggleAdminDrawer(this.querySelector('#adminPanelBtn'));
      } else {
        this._toggleCustomerSelectionDrawer(this.querySelector('#customerSelectionBtn'));
      }
    }
  }
}

customElements.define('app-root', App);
