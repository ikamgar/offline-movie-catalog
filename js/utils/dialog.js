/**
 * Shared modal focus management (P5b / FE-14, hardened in Phase 5 Step 7).
 *
 * One lightweight trap for every light-DOM dialog:
 * - keeps Tab / Shift+Tab inside the topmost dialog (excluding hidden,
 *   visibility:hidden, inert, aria-hidden, and disabled controls)
 * - Escape closes only the TOP dialog (a confirm over an edit modal
 *   does not close the edit modal behind it)
 * - restores focus safely to a connected, visible, enabled opener, an
 *   explicit fallback, or the underlying stacked dialog
 * - coordinates ref-counted body scroll locking for opt-in dialogs
 * - exposes hasActiveDialog() so global shortcuts do not interfere with modals
 *
 * Usage:
 *   this._releaseFocus = trapFocus(box, {
 *     onClose: () => this.hide(),
 *     fallbackFocus: () => document.getElementById('triggerBtn'),
 *     lockScroll: true
 *   });
 *   // in close/hide/disconnectedCallback():
 *   if (this._releaseFocus) { this._releaseFocus(); this._releaseFocus = null; }
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

const NATIVELY_FOCUSABLE_TAGS = new Set(['A', 'AREA', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME']);

const stack = [];
let scrollLockCount = 0;
let savedBodyOverflow = '';

function acquireScrollLock() {
  if (typeof document === 'undefined' || !document.body) return;
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow || '';
    document.body.style.overflow = 'hidden';
  }
  scrollLockCount += 1;
}

function releaseScrollLock() {
  if (scrollLockCount <= 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount === 0 && typeof document !== 'undefined' && document.body) {
    document.body.style.overflow = savedBodyOverflow;
    savedBodyOverflow = '';
  }
}

function isConnectedToDocument(el) {
  if (!el) return false;
  if (typeof document !== 'undefined' && typeof document.contains === 'function') {
    return document.contains(el);
  }
  return el.isConnected !== false;
}

function getStyle(el) {
  if (!el) return null;
  if (typeof getComputedStyle === 'function') {
    try {
      return getComputedStyle(el);
    } catch {
      // Fall back to inline style in minimal test environments
    }
  }
  return el.style || null;
}

function isDisabled(el) {
  if (!el) return true;
  if (el.disabled === true) return true;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) return true;
  if (typeof el.matches === 'function') {
    try {
      if (el.matches(':disabled')) return true;
    } catch {
      // Ignore unsupported pseudo-selector in stubs
    }
  }
  return false;
}

function isHiddenOrInert(el) {
  let node = el;
  while (node && node !== document && node !== document.documentElement) {
    if (node.hidden === true) return true;
    if (typeof node.hasAttribute === 'function') {
      if (node.hasAttribute('hidden') || node.hasAttribute('inert')) return true;
      if (node.getAttribute('aria-hidden') === 'true') return true;
    }
    if (node.inert === true) return true;
    const cs = getStyle(node);
    if (cs && cs.display === 'none') return true;
    node = node.parentElement || node.parentNode || null;
  }

  const selfStyle = getStyle(el);
  if (selfStyle && (selfStyle.visibility === 'hidden' || selfStyle.visibility === 'collapse')) {
    return true;
  }

  // Layout geometry check in real browsers (skipped only when layout APIs are absent in stubs)
  if (typeof el.getClientRects === 'function') {
    const hasRect = el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
    if (!hasRect) return true;
  }

  return false;
}

function canReceiveFocus(el, { allowNegativeTabIndex = false } = {}) {
  if (!el || typeof el.focus !== 'function') return false;
  if (typeof document !== 'undefined' && (el === document.body || el === document.documentElement)) {
    return false;
  }
  if (!isConnectedToDocument(el)) return false;
  if (isDisabled(el)) return false;
  if (isHiddenOrInert(el)) return false;

  const hasExplicitTabIndex = typeof el.hasAttribute === 'function' && el.hasAttribute('tabindex');
  if (hasExplicitTabIndex) {
    const rawIdx = parseInt(el.getAttribute('tabindex'), 10);
    if (!Number.isNaN(rawIdx)) {
      if (rawIdx < 0 && !allowNegativeTabIndex) return false;
      return true;
    }
  }

  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'A' || tag === 'AREA') {
    return typeof el.hasAttribute === 'function' ? el.hasAttribute('href') : Boolean(el.href);
  }
  if (tag === 'INPUT') {
    const type = (el.type || (typeof el.getAttribute === 'function' ? el.getAttribute('type') : '') || '').toLowerCase();
    return type !== 'hidden';
  }
  if (NATIVELY_FOCUSABLE_TAGS.has(tag)) return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true') return true;
  }
  return false;
}

/**
 * Return all genuinely focusable descendants inside `container` in DOM order.
 *
 * @param {HTMLElement} container
 * @returns {HTMLElement[]}
 */
export function focusableItems(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR))
    .filter((el) => canReceiveFocus(el, { allowNegativeTabIndex: false }));
}

/**
 * True when at least one modal dialog focus trap is currently active.
 * Does not report ordinary responsive drawers.
 *
 * @returns {boolean}
 */
export function hasActiveDialog() {
  return stack.length > 0;
}

/**
 * Trap keyboard focus inside `container` until the returned
 * release function is called. Nested calls form a LIFO stack; only the
 * topmost entry reacts to keys and enforces the trap.
 *
 * Calling trapFocus() again for a container already in the stack deduplicates
 * without altering its original opener or stacking order.
 *
 * @param {HTMLElement} container - the role="dialog" element
 * @param {{
 *   onClose?: () => void,
 *   fallbackFocus?: HTMLElement | (() => HTMLElement | null) | null,
 *   lockScroll?: boolean,
 *   opener?: HTMLElement | null
 * }} [options]
 * @returns {((opts?: { restoreFocus?: boolean }) => void) & { updateContainer: (nextContainer: HTMLElement, opts?: { preserveFocus?: boolean }) => void }}
 */
export function trapFocus(container, options = {}) {
  const {
    onClose,
    fallbackFocus = null,
    lockScroll = false,
    opener: explicitOpener
  } = options || {};

  if (!container) {
    const noop = () => {};
    noop.updateContainer = () => {};
    return noop;
  }

  // Deduplicate repeated trapping of the same container without changing opener or stack order
  const existing = stack.find((h) => h.container === container);
  if (existing) {
    if (typeof onClose === 'function') existing.onClose = onClose;
    if (fallbackFocus !== null && fallbackFocus !== undefined) {
      existing.fallbackFocus = fallbackFocus;
    }
    if (lockScroll && !existing.lockScroll) {
      existing.lockScroll = true;
      acquireScrollLock();
    }
    if (stack[stack.length - 1] === existing) {
      const active = document.activeElement;
      if (!active || (active !== container && !container.contains(active))) {
        container.focus();
      }
    }
    return existing.release;
  }

  if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
  const opener = explicitOpener !== undefined ? explicitOpener : document.activeElement;
  const handle = {
    container,
    onClose,
    fallbackFocus,
    lockScroll: Boolean(lockScroll),
    opener,
    released: false,
    release: null
  };

  handle.onFocusIn = (e) => {
    if (stack[stack.length - 1] !== handle) return;
    const c = handle.container;
    if (!c) return;
    if (e.target === c || c.contains(e.target)) return;
    const items = focusableItems(c);
    (items[0] || c).focus();
  };

  handle.onKeydown = (e) => {
    if (stack[stack.length - 1] !== handle) return;
    const c = handle.container;
    if (!c) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (typeof handle.onClose === 'function') handle.onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = focusableItems(c);
    if (!items.length) {
      e.preventDefault();
      c.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = active !== null && c.contains(active);
    if (e.shiftKey) {
      if (!inside || active === first || active === c) {
        e.preventDefault();
        last.focus();
      }
    } else if (!inside || active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const release = function releaseFocus({ restoreFocus = true } = {}) {
    if (handle.released) return;
    handle.released = true;

    const idx = stack.indexOf(handle);
    const wasTop = idx === stack.length - 1;
    if (idx >= 0) stack.splice(idx, 1);

    document.removeEventListener('focusin', handle.onFocusIn, true);
    document.removeEventListener('keydown', handle.onKeydown, true);

    if (handle.lockScroll) {
      releaseScrollLock();
    }

    // Non-LIFO safety: closing an underlying dialog must never steal focus from the topmost dialog
    if (!restoreFocus || !wasTop) return;

    if (canReceiveFocus(handle.opener, { allowNegativeTabIndex: true })) {
      handle.opener.focus();
      return;
    }

    let fallbackEl = null;
    if (typeof handle.fallbackFocus === 'function') {
      try {
        fallbackEl = handle.fallbackFocus();
      } catch {
        fallbackEl = null;
      }
    } else {
      fallbackEl = handle.fallbackFocus;
    }

    if (canReceiveFocus(fallbackEl, { allowNegativeTabIndex: true })) {
      fallbackEl.focus();
      return;
    }

    const nextTop = stack[stack.length - 1];
    if (nextTop && nextTop.container && canReceiveFocus(nextTop.container, { allowNegativeTabIndex: true })) {
      const items = focusableItems(nextTop.container);
      (items[0] || nextTop.container).focus();
    }
  };

  /**
   * Rebind an active trap to a newly rendered dialog node (e.g. after innerHTML
   * replacement during async loading or role change) without losing the opener,
   * stacking order, or scroll-lock balance.
   */
  release.updateContainer = function updateContainer(nextContainer, { preserveFocus = true } = {}) {
    if (handle.released || !nextContainer) return;
    if (!nextContainer.hasAttribute('tabindex')) {
      nextContainer.setAttribute('tabindex', '-1');
    }
    handle.container = nextContainer;
    if (preserveFocus && stack[stack.length - 1] === handle) {
      const active = document.activeElement;
      if (!active || (active !== nextContainer && !nextContainer.contains(active))) {
        nextContainer.focus();
      }
    }
  };

  handle.release = release;

  document.addEventListener('focusin', handle.onFocusIn, true);
  document.addEventListener('keydown', handle.onKeydown, true);
  stack.push(handle);
  if (handle.lockScroll) {
    acquireScrollLock();
  }
  container.focus();

  return release;
}
