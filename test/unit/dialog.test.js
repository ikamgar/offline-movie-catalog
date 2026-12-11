'use strict';
/**
 * Phase 5 Step 7 — Unit tests for js/utils/dialog.js.
 *
 * Verifies focusable discovery filtering, active-dialog stack tracking,
 * trap deduplication, idempotent & non-LIFO release, safe opener/fallback
 * focus restoration, container rebinding (updateContainer), and ref-counted
 * body scroll locking.
 */

const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

// ─── Minimal DOM harness for Node ────────────────────────────────────────────

class FakeElement {
  constructor(tagName, attrs = {}, opts = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map();
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) this.attrs.set(k.toLowerCase(), String(v));
    }
    this.style = Object.assign({}, opts.style || {});
    this.computedStyle = Object.assign({}, opts.computedStyle || {});
    this.disabled = Boolean(opts.disabled || this.attrs.has('disabled'));
    this.hidden = Boolean(opts.hidden || this.attrs.has('hidden'));
    this.inert = Boolean(opts.inert || this.attrs.has('inert'));
    this.isContentEditable = Boolean(opts.isContentEditable);
    this.parentElement = null;
    this.parentNode = null;
    this.children = [];
    this.isConnected = false;
    this.id = this.attrs.get('id') || '';
    this.type = this.attrs.get('type') || '';
    this.href = this.attrs.get('href') || '';
    this._doc = null;
    this.focusCalls = 0;
  }

  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    const setConnected = (node, connected, doc) => {
      node.isConnected = connected;
      node._doc = doc;
      for (const c of node.children) setConnected(c, connected, doc);
    };
    setConnected(child, this.isConnected, this._doc);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
      const disconnect = (node) => {
        node.isConnected = false;
        for (const c of node.children) disconnect(c);
      };
      disconnect(child);
    }
    return child;
  }

  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }

  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  hasAttribute(name) {
    return this.attrs.has(name.toLowerCase());
  }

  getAttribute(name) {
    const key = name.toLowerCase();
    return this.attrs.has(key) ? this.attrs.get(key) : null;
  }

  setAttribute(name, value) {
    const key = name.toLowerCase();
    this.attrs.set(key, String(value));
    if (key === 'id') this.id = String(value);
    if (key === 'type') this.type = String(value);
    if (key === 'href') this.href = String(value);
    if (key === 'disabled') this.disabled = true;
    if (key === 'hidden') this.hidden = true;
    if (key === 'inert') this.inert = true;
  }

  removeAttribute(name) {
    const key = name.toLowerCase();
    this.attrs.delete(key);
    if (key === 'disabled') this.disabled = false;
    if (key === 'hidden') this.hidden = false;
    if (key === 'inert') this.inert = false;
  }

  focus() {
    this.focusCalls += 1;
    if (this._doc) {
      this._doc.activeElement = this;
      this._doc.dispatch('focusin', { target: this });
    }
  }

  querySelectorAll() {
    // Return all descendants in document order; dialog.js's canReceiveFocus()
    // performs the authoritative semantic and visibility checks.
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class FakeDocument {
  constructor() {
    this.documentElement = new FakeElement('html');
    this.documentElement.isConnected = true;
    this.documentElement._doc = this;
    this.body = new FakeElement('body', {}, { style: { overflow: '' } });
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
    this._listeners = new Map();
  }

  contains(el) {
    return this.documentElement.contains(el);
  }

  addEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    if (!this._listeners.has(key)) this._listeners.set(key, []);
    const list = this._listeners.get(key);
    if (!list.includes(fn)) list.push(fn);
  }

  removeEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    const list = this._listeners.get(key);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  listenerCount(type, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    return (this._listeners.get(key) || []).length;
  }

  dispatch(type, eventInit = {}) {
    const evt = Object.assign({
      type,
      target: this.activeElement,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; }
    }, eventInit);
    const key = `${type}:true`;
    const list = (this._listeners.get(key) || []).slice();
    for (const fn of list) fn(evt);
    return evt;
  }
}

describe('js/utils/dialog.js — Phase 5 Step 7 focus trap & scroll lock', () => {
  let dialogMod;
  let origDocument;
  let origGetComputedStyle;
  let doc;

  before(async () => {
    origDocument = global.document;
    origGetComputedStyle = global.getComputedStyle;
    dialogMod = await import('../../js/utils/dialog.js');
  });

  beforeEach(() => {
    doc = new FakeDocument();
    global.document = doc;
    global.getComputedStyle = (el) => ({
      display: el.computedStyle.display || el.style.display || 'block',
      visibility: el.computedStyle.visibility || el.style.visibility || 'visible'
    });
  });

  after(() => {
    if (origDocument === undefined) delete global.document;
    else global.document = origDocument;
    if (origGetComputedStyle === undefined) delete global.getComputedStyle;
    else global.getComputedStyle = origGetComputedStyle;
  });

  it('focusableItems excludes visibility:hidden, visibility:collapse, [hidden], [inert], [aria-hidden="true"], display:none, disabled, and input[type="hidden"]', () => {
    const container = new FakeElement('div', { role: 'dialog' });
    doc.body.appendChild(container);

    const visibleBtn = new FakeElement('button', { id: 'visibleBtn' });
    const roleBtn = new FakeElement('div', { id: 'roleBtn', role: 'button', tabindex: '0' });
    const link = new FakeElement('a', { id: 'validLink', href: '#top' });
    const textInput = new FakeElement('input', { id: 'textInput', type: 'text' });

    const visHidden = new FakeElement('button', { id: 'visHidden' }, { computedStyle: { visibility: 'hidden' } });
    const visCollapse = new FakeElement('button', { id: 'visCollapse' }, { computedStyle: { visibility: 'collapse' } });
    const attrHidden = new FakeElement('button', { id: 'attrHidden', hidden: '' });
    const inertWrap = new FakeElement('div', { inert: '' });
    const insideInert = new FakeElement('button', { id: 'insideInert' });
    inertWrap.appendChild(insideInert);

    const ariaHiddenWrap = new FakeElement('div', { 'aria-hidden': 'true' });
    const insideAriaHidden = new FakeElement('button', { id: 'insideAriaHidden' });
    ariaHiddenWrap.appendChild(insideAriaHidden);

    const displayNoneWrap = new FakeElement('div', {}, { style: { display: 'none' } });
    const insideDisplayNone = new FakeElement('button', { id: 'insideDisplayNone' });
    displayNoneWrap.appendChild(insideDisplayNone);

    const disabledBtn = new FakeElement('button', { id: 'disabledBtn', disabled: '' });
    const hiddenInput = new FakeElement('input', { id: 'hiddenInput', type: 'hidden' });
    const negTab = new FakeElement('div', { id: 'negTab', tabindex: '-1' });
    const hreflessLink = new FakeElement('a', { id: 'hreflessLink' });

    for (const el of [
      visibleBtn, visHidden, visCollapse, attrHidden, inertWrap,
      ariaHiddenWrap, displayNoneWrap, disabledBtn, hiddenInput,
      negTab, hreflessLink, roleBtn, link, textInput
    ]) {
      container.appendChild(el);
    }

    const items = dialogMod.focusableItems(container);
    assert.deepEqual(
      items.map((el) => el.id),
      ['visibleBtn', 'roleBtn', 'validLink', 'textInput']
    );
  });

  it('hasActiveDialog reflects stack state and cleans up document listeners on release', () => {
    assert.equal(dialogMod.hasActiveDialog(), false);

    const opener = new FakeElement('button', { id: 'opener' });
    const dlg = new FakeElement('div', { id: 'dlg1', role: 'dialog' });
    doc.body.appendChild(opener);
    doc.body.appendChild(dlg);
    opener.focus();

    const release = dialogMod.trapFocus(dlg);
    assert.equal(dialogMod.hasActiveDialog(), true);
    assert.equal(dlg.getAttribute('tabindex'), '-1');
    assert.equal(doc.activeElement, dlg);
    assert.equal(doc.listenerCount('keydown', true), 1);
    assert.equal(doc.listenerCount('focusin', true), 1);

    release();
    assert.equal(dialogMod.hasActiveDialog(), false);
    assert.equal(doc.activeElement, opener);
    assert.equal(doc.listenerCount('keydown', true), 0);
    assert.equal(doc.listenerCount('focusin', true), 0);

    // Release is idempotent
    release();
    assert.equal(dialogMod.hasActiveDialog(), false);
  });

  it('wraps Tab and Shift+Tab inside the topmost dialog and pulls stray focusin back', () => {
    const dlg = new FakeElement('div', { id: 'dlg', role: 'dialog' });
    const b1 = new FakeElement('button', { id: 'b1' });
    const b2 = new FakeElement('button', { id: 'b2' });
    const outside = new FakeElement('button', { id: 'outside' });
    dlg.appendChild(b1);
    dlg.appendChild(b2);
    doc.body.appendChild(outside);
    doc.body.appendChild(dlg);

    const release = dialogMod.trapFocus(dlg);

    b2.focus();
    const tabEvt = doc.dispatch('keydown', { key: 'Tab', shiftKey: false });
    assert.equal(tabEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, b1);

    const shiftTabEvt = doc.dispatch('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(shiftTabEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, b2);

    // Focus escaping outside is pulled back inside
    outside.focus();
    assert.equal(doc.activeElement, b1);

    release();
  });

  it('Escape closes only the topmost stacked dialog and stops propagation', () => {
    const dlg1 = new FakeElement('div', { id: 'dlg1', role: 'dialog' });
    const dlg2 = new FakeElement('div', { id: 'dlg2', role: 'dialog' });
    const b1 = new FakeElement('button', { id: 'b1' });
    dlg1.appendChild(b1);
    doc.body.appendChild(dlg1);
    doc.body.appendChild(dlg2);

    let closed1 = 0;
    let closed2 = 0;
    const rel1 = dialogMod.trapFocus(dlg1, { onClose: () => { closed1++; rel1(); } });
    b1.focus();
    const rel2 = dialogMod.trapFocus(dlg2, { onClose: () => { closed2++; rel2(); } });

    const evt1 = doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(evt1.propagationStopped, true);
    assert.equal(closed2, 1);
    assert.equal(closed1, 0);
    assert.equal(dialogMod.hasActiveDialog(), true);
    assert.equal(doc.activeElement, b1);

    const evt2 = doc.dispatch('keydown', { key: 'Escape' });
    assert.equal(evt2.propagationStopped, true);
    assert.equal(closed1, 1);
    assert.equal(dialogMod.hasActiveDialog(), false);
  });

  it('deduplicates repeated trapFocus() on the same container without changing opener or leaking scroll lock', () => {
    const opener = new FakeElement('button', { id: 'origOpener' });
    const other = new FakeElement('button', { id: 'otherBtn' });
    const dlg = new FakeElement('div', { id: 'dlg', role: 'dialog' });
    doc.body.appendChild(opener);
    doc.body.appendChild(other);
    doc.body.appendChild(dlg);

    opener.focus();
    const relA = dialogMod.trapFocus(dlg, { lockScroll: true });
    assert.equal(doc.body.style.overflow, 'hidden');

    // Second trap on same container returns same release & preserves original opener
    const relB = dialogMod.trapFocus(dlg, { lockScroll: true, opener: other });
    assert.equal(relB, relA);
    assert.equal(doc.listenerCount('keydown', true), 1);

    relA();
    assert.equal(dialogMod.hasActiveDialog(), false);
    assert.equal(doc.activeElement, opener);
    assert.equal(doc.body.style.overflow, '');
  });

  it('non-LIFO close of an underlying dialog does not steal focus from the topmost dialog', () => {
    const opener = new FakeElement('button', { id: 'opener' });
    const dlg1 = new FakeElement('div', { id: 'dlg1', role: 'dialog' });
    const dlg2 = new FakeElement('div', { id: 'dlg2', role: 'dialog' });
    const topBtn = new FakeElement('button', { id: 'topBtn' });
    dlg2.appendChild(topBtn);
    doc.body.appendChild(opener);
    doc.body.appendChild(dlg1);
    doc.body.appendChild(dlg2);

    opener.focus();
    const rel1 = dialogMod.trapFocus(dlg1, { lockScroll: true });
    const rel2 = dialogMod.trapFocus(dlg2, { lockScroll: true });
    topBtn.focus();

    // Underlying dialog closes while top dialog is still active
    rel1();
    assert.equal(doc.activeElement, topBtn, 'closing underlying dialog must not steal focus from top dialog');
    assert.equal(dialogMod.hasActiveDialog(), true);
    assert.equal(doc.body.style.overflow, 'hidden', 'scroll lock must remain active for top dialog');

    // Closing top dialog releases remaining lock and restores safely
    rel2();
    assert.equal(dialogMod.hasActiveDialog(), false);
    assert.equal(doc.body.style.overflow, '');
  });

  it('skips detached, disabled, hidden, inert, and body openers and uses fallbackFocus', () => {
    const fallback = new FakeElement('button', { id: 'fallbackBtn' });
    const dlg = new FakeElement('div', { id: 'dlg', role: 'dialog' });
    doc.body.appendChild(fallback);
    doc.body.appendChild(dlg);

    // 1. Detached opener
    const detached = new FakeElement('button', { id: 'detached' });
    doc.body.appendChild(detached);
    detached.focus();
    let rel = dialogMod.trapFocus(dlg, { fallbackFocus: () => fallback });
    detached.remove();
    rel();
    assert.equal(doc.activeElement, fallback);

    // 2. Disabled opener
    const disabledLater = new FakeElement('button', { id: 'disabledLater' });
    doc.body.appendChild(disabledLater);
    disabledLater.focus();
    rel = dialogMod.trapFocus(dlg, { fallbackFocus: fallback });
    disabledLater.disabled = true;
    rel();
    assert.equal(doc.activeElement, fallback);

    // 3. Hidden / inert opener
    const hiddenWrap = new FakeElement('div', { id: 'hiddenWrap' });
    const hiddenOpener = new FakeElement('button', { id: 'hiddenOpener' });
    hiddenWrap.appendChild(hiddenOpener);
    doc.body.appendChild(hiddenWrap);
    hiddenOpener.focus();
    rel = dialogMod.trapFocus(dlg, { fallbackFocus: () => fallback });
    hiddenWrap.style.display = 'none';
    rel();
    assert.equal(doc.activeElement, fallback);

    // 4. document.body as opener
    doc.activeElement = doc.body;
    rel = dialogMod.trapFocus(dlg, { fallbackFocus: () => fallback });
    rel();
    assert.equal(doc.activeElement, fallback);
  });

  it('falls back to the underlying stacked dialog when both opener and fallbackFocus are invalid', () => {
    const dlg1 = new FakeElement('div', { id: 'dlg1', role: 'dialog' });
    const dlg1Btn = new FakeElement('button', { id: 'dlg1Btn' });
    const tempTrigger = new FakeElement('button', { id: 'tempTrigger' });
    dlg1.appendChild(dlg1Btn);
    dlg1.appendChild(tempTrigger);

    const dlg2 = new FakeElement('div', { id: 'dlg2', role: 'dialog' });
    doc.body.appendChild(dlg1);
    doc.body.appendChild(dlg2);

    const rel1 = dialogMod.trapFocus(dlg1);
    tempTrigger.focus();
    const rel2 = dialogMod.trapFocus(dlg2, { fallbackFocus: () => null });
    tempTrigger.remove();

    rel2();
    assert.equal(doc.activeElement, dlg1Btn);
    rel1();
  });

  it('release({ restoreFocus: false }) suppresses focus restoration for disconnect cleanup', () => {
    const opener = new FakeElement('button', { id: 'opener' });
    const dlg = new FakeElement('div', { id: 'dlg', role: 'dialog' });
    doc.body.appendChild(opener);
    doc.body.appendChild(dlg);
    opener.focus();

    const rel = dialogMod.trapFocus(dlg);
    const prevFocusCalls = opener.focusCalls;
    rel({ restoreFocus: false });
    assert.equal(opener.focusCalls, prevFocusCalls);
    assert.equal(dialogMod.hasActiveDialog(), false);
  });

  it('updateContainer rebinds active trap after DOM replacement without losing opener or scroll lock', () => {
    const opener = new FakeElement('button', { id: 'opener' });
    const dlgOld = new FakeElement('div', { id: 'dlgOld', role: 'dialog' });
    const dlgNew = new FakeElement('div', { id: 'dlgNew', role: 'dialog' });
    const newBtn = new FakeElement('button', { id: 'newBtn' });
    dlgNew.appendChild(newBtn);
    doc.body.appendChild(opener);
    doc.body.appendChild(dlgOld);

    opener.focus();
    const rel = dialogMod.trapFocus(dlgOld, { lockScroll: true });
    assert.equal(doc.activeElement, dlgOld);

    // Simulate innerHTML replacement
    dlgOld.remove();
    doc.body.appendChild(dlgNew);
    rel.updateContainer(dlgNew);

    assert.equal(dlgNew.getAttribute('tabindex'), '-1');
    assert.equal(doc.activeElement, dlgNew);
    assert.equal(doc.body.style.overflow, 'hidden');

    // Tab wraps inside the replacement container (from last focusable back to first)
    newBtn.focus();
    const tabEvt = doc.dispatch('keydown', { key: 'Tab', shiftKey: false });
    assert.equal(tabEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, newBtn);

    // Shift+Tab from container itself wraps to last focusable inside replacement container
    dlgNew.focus();
    const shiftTabEvt = doc.dispatch('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(shiftTabEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, newBtn);

    rel();
    assert.equal(doc.activeElement, opener);
    assert.equal(doc.body.style.overflow, '');
    assert.equal(dialogMod.hasActiveDialog(), false);
  });

  it('coordinates ref-counted scroll locking and restores pre-existing body overflow only on final lock release', () => {
    doc.body.style.overflow = 'auto';

    const dlg1 = new FakeElement('div', { id: 'dlg1', role: 'dialog' });
    const dlg2 = new FakeElement('div', { id: 'dlg2', role: 'dialog' });
    const dlg3 = new FakeElement('div', { id: 'dlg3', role: 'dialog' });
    doc.body.appendChild(dlg1);
    doc.body.appendChild(dlg2);
    doc.body.appendChild(dlg3);

    // Opt-out dialog does not alter body overflow
    const relOptOut = dialogMod.trapFocus(dlg3, { lockScroll: false });
    assert.equal(doc.body.style.overflow, 'auto');
    relOptOut();
    assert.equal(doc.body.style.overflow, 'auto');

    // Two overlapping opt-in dialogs
    const rel1 = dialogMod.trapFocus(dlg1, { lockScroll: true });
    assert.equal(doc.body.style.overflow, 'hidden');

    const rel2 = dialogMod.trapFocus(dlg2, { lockScroll: true });
    assert.equal(doc.body.style.overflow, 'hidden');

    rel2();
    assert.equal(doc.body.style.overflow, 'hidden', 'overflow must stay hidden while first locking dialog is open');

    rel1();
    assert.equal(doc.body.style.overflow, 'auto', 'pre-existing overflow must be restored when final locking dialog closes');
  });

  it('handles null container gracefully without throwing or polluting stack', () => {
    const rel = dialogMod.trapFocus(null, { lockScroll: true });
    assert.equal(typeof rel, 'function');
    assert.equal(typeof rel.updateContainer, 'function');
    assert.equal(dialogMod.hasActiveDialog(), false);
    assert.equal(doc.body.style.overflow || '', '');
    rel.updateContainer(null);
    rel();
    assert.equal(dialogMod.hasActiveDialog(), false);
  });
});
