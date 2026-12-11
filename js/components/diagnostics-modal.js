/**
 * DiagnosticsModal Component
 *
 * Admin-only diagnostics page showing catalog health.
 */

import { store } from '../store.js';
import { html, raw } from '../utils/html.js';
import { trapFocus } from '../utils/dialog.js';

class DiagnosticsModal extends HTMLElement {
  constructor() {
    super();
    this._releaseFocus = null;
    this._report = null;
    this._loadSeq = 0;
  }

  disconnectedCallback() {
    this._loadSeq++;
    if (this._releaseFocus) {
      this._releaseFocus({ restoreFocus: false });
      this._releaseFocus = null;
    }
  }

  async show() {
    const seq = ++this._loadSeq;
    this.classList.remove('hidden');
    this.innerHTML = this._renderLoading();
    this._bindClose();
    const dialog = this.querySelector('#diagModal');
    if (this._releaseFocus) {
      this._releaseFocus.updateContainer(dialog);
    } else {
      this._releaseFocus = trapFocus(dialog, {
        onClose: () => this.hide(),
        lockScroll: true,
        fallbackFocus: () => document.getElementById('diagnosticsBtn') || document.getElementById('loginBtn')
      });
    }

    const report = await store.fetchDiagnostics();
    if (seq !== this._loadSeq || this.classList.contains('hidden')) return;
    this._report = report;
    this._renderReport();
  }

  hide() {
    this._loadSeq++;
    this.classList.add('hidden');
    this._report = null;
    if (this._releaseFocus) {
      this._releaseFocus();
      this._releaseFocus = null;
    }
  }

  _renderLoading() {
    return html`
      <div class="modal-backdrop" id="diagBackdrop">
        <div class="modal diag-modal" id="diagModal" role="dialog" aria-modal="true" aria-labelledby="diagTitle">
          <div class="modal-header">
            <h3 class="modal-title" id="diagTitle">وضعیت سیستم</h3>
            <button type="button" class="btn-icon modal-close" id="closeDiag" aria-label="بستن">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
              </svg>
            </button>
          </div>
          <div class="modal-body diag-modal-loading">
            <div class="loading-spinner"></div>
          </div>
        </div>
      </div>
    `;
  }

  _afterRender(focusWasOnClose) {
    this._bindClose();
    const dialog = this.querySelector('#diagModal');
    if (this._releaseFocus && dialog) {
      this._releaseFocus.updateContainer(dialog, { preserveFocus: !focusWasOnClose });
    }
    if (focusWasOnClose) {
      this.querySelector('#closeDiag')?.focus();
    }
  }

  _renderReport() {
    const focusWasOnClose = Boolean(document.activeElement && document.activeElement.id === 'closeDiag');
    const r = this._report;
    if (!r) {
      this.innerHTML = html`
        <div class="modal-backdrop" id="diagBackdrop">
          <div class="modal diag-modal" id="diagModal" role="dialog" aria-modal="true" aria-labelledby="diagTitle">
            <div class="modal-header">
              <h3 class="modal-title" id="diagTitle">وضعیت سیستم</h3>
              <button type="button" class="btn-icon modal-close" id="closeDiag" aria-label="بستن">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
              </svg>
              </button>
            </div>
            <div class="modal-body">
              <p class="diag-error-text">بارگذاری diagnostics ممکن نیست. آیا سرور در حال اجراست؟</p>
            </div>
          </div>
        </div>
      `;
      this._afterRender(focusWasOnClose);
      return;
    }

    const s = r.summary;
    const issues = r.issues;

    this.innerHTML = html`
      <div class="modal-backdrop" id="diagBackdrop">
        <div class="modal diag-modal" id="diagModal" role="dialog" aria-modal="true" aria-labelledby="diagTitle">
          <div class="modal-header">
            <h3 class="modal-title" id="diagTitle">وضعیت سیستم</h3>
            <button type="button" class="btn-icon modal-close" id="closeDiag" aria-label="بستن">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 6 6 18"/><path d="m6 6 12 12"/>
              </svg>
            </button>
          </div>
          <div class="modal-body diag-modal-body">
            <div class="diag-stats-grid">
              <div class="diag-stat-card">
                <div class="diag-stat-number">${s.totalMovies}</div>
                <div class="diag-stat-label">فیلم</div>
              </div>
              <div class="diag-stat-card">
                <div class="diag-stat-number">${s.totalFiles}</div>
                <div class="diag-stat-label">فایل پوستر</div>
              </div>
              <div class="diag-stat-card">
                <div class="diag-stat-number">${s.totalGenres}</div>
                <div class="diag-stat-label">ژانر</div>
              </div>
              <div class="diag-stat-card">
                <div class="diag-stat-number ${s.totalIssues > 0 ? 'diag-warn' : 'diag-ok'}">${s.totalIssues}</div>
                <div class="diag-stat-label">مشکل</div>
              </div>
              <div class="diag-stat-card">
                <div class="diag-stat-number">${s.totalGames || 0}</div>
                <div class="diag-stat-label">بازی</div>
              </div>
            </div>

            ${raw(this._renderStorageWarnings(r.storage && r.storage.warnings))}

            ${raw(this._renderTypeBreakdown(s.typeCounts))}

            ${raw(this._renderIssueSection('شناسه‌های تکراری', issues.duplicateIds, 'warning',
              (item) => html`شناسه #${item.id} ${item.count} بار تکرار شده${item.paths ? ` — ${item.paths.join('، ')}` : ''}`))}

            ${raw(this._renderIssueSection('عنوان سریال تکراری', issues.duplicateSeriesTitles, 'warning',
              (item) => html`"${item.title}" ${item.count} بار تکرار شده`))}

            ${raw(this._renderIssueSection('تداخل اطلاعات', issues.conflictingMetadata, 'warning',
              (item) => {
                const entries = item.entries || [];
                const titles = entries.map(e => e.title || e.path || '').filter(Boolean);
                if (titles.length >= 2) {
                  return html`${item.key || item.id || ''} — عنوان‌های متفاوت: «${titles[0]}» و «${titles[1]}»`;
                }
                return html`${item.key || item.id || item.title || ''} — ${item.reason || ''}`;
              }))}

            ${raw(this._renderIssueSection('نام فایل نامعتبر', issues.invalidFilenames, 'error',
              (item) => html`${item.file} — ${item.reason}`))}

            ${raw(this._renderIssueSection('نوع ناشناخته', issues.unknownTypes, 'warning',
              (item) => html`#${item.id} — ${item.title}`))}

            ${raw(this._renderIssueSection('متادیتای یتیم', issues.orphanMetadata, 'warning',
              (item) => html`${item.key}`))}

            ${raw(this._renderIssueSection('پوسترهای گمشده', issues.missingPosters, 'error',
              (item) => html`#${item.id} — ${item.title}`))}

            ${raw(this._renderIssueSection('سال‌های گمشده', issues.missingYears, 'warning',
              (item) => html`#${item.id} — ${item.title} (سال: ${item.year})`))}

            ${raw(this._renderIssueSection('ژانرهای خالی', issues.emptyGenres, 'warning',
              (item) => html`#${item.id} — ${item.title}`))}

            ${raw(this._renderIssueSection('لینک‌های شکسته', issues.brokenLinks, 'error',
              (item) => html`#${item.id} — ${item.path}`))}

            ${(issues.duplicateIds.length === 0 && issues.duplicateSeriesTitles.length === 0 &&
              issues.missingPosters.length === 0 &&
              issues.missingYears.length === 0 && issues.brokenLinks.length === 0 &&
              issues.emptyGenres.length === 0 &&
              (issues.invalidFilenames || []).length === 0 &&
              (issues.unknownTypes || []).length === 0 &&
              (issues.orphanMetadata || []).length === 0 &&
              (issues.conflictingMetadata || []).length === 0) ?
              raw('<div class="diag-all-clear">همه بررسی‌ها رد شد — مشکلی یافت نشد</div>') : ''}
          </div>
        </div>
      </div>
    `;

    this._afterRender(focusWasOnClose);
  }

  _renderTypeBreakdown(typeCounts) {
    if (!typeCounts || Object.keys(typeCounts).length === 0) return '';
    return html`
      <div class="diag-section">
        <h4 class="diag-section-title">انواع رسانه</h4>
        <div class="diag-type-list">
          ${raw(Object.entries(typeCounts).map(([type, count]) => html`
            <div class="diag-type-chip">
              <span class="diag-type-count">${count}</span> ${type}
            </div>
          `).join(''))}
        </div>
      </div>
    `;
  }

  _renderStorageWarnings(warnings) {
    if (!warnings || warnings.length === 0) return '';
    const labels = {
      'corrupt-quarantined': 'فایل خراب قرنطینه شد',
      'restored-from-backup': 'بازیابی از نسخه پشتیبان',
      'migrated-metadata': 'انتقال اطلاعات تکمیلی'
    };
    return html`
      <div class="diag-section">
        <h4 class="diag-section-title">
          <span class="diag-severity-dot diag-severity-dot--warning"></span>
          هشدارهای ذخیره‌سازی
          <span class="diag-section-count">(${warnings.length})</span>
        </h4>
        <div class="diag-issue-list">
          ${raw(warnings.slice(0, 50).map(w => html`
            <div class="diag-issue-item">
              ${labels[w.kind] || w.kind} — ${w.file}${w.detail ? ` (${w.detail})` : ''}
            </div>
          `).join(''))}
        </div>
      </div>
    `;
  }

  _renderIssueSection(title, items, severity, renderFn) {
    if (!items || items.length === 0) return '';
    const dotClass = severity === 'error' ? 'diag-severity-dot--error' : 'diag-severity-dot--warning';
    return html`
      <div class="diag-section">
        <h4 class="diag-section-title">
          <span class="diag-severity-dot ${dotClass}"></span>
          ${title}
          <span class="diag-section-count">(${items.length})</span>
        </h4>
        <div class="diag-issue-list">
          ${raw(items.slice(0, 50).map(item => html`
            <div class="diag-issue-item">
              ${raw(renderFn(item))}
            </div>
          `).join(''))}
          ${items.length > 50 ? raw(html`<div class="diag-issue-more">...و ${items.length - 50} مورد دیگر</div>`) : ''}
        </div>
      </div>
    `;
  }

  _bindClose() {
    const backdrop = this.querySelector('#diagBackdrop');
    const closeBtn = this.querySelector('#closeDiag');
    const modal = this.querySelector('#diagModal');
    if (backdrop) backdrop.addEventListener('click', (e) => { if (e.target === backdrop) this.hide(); });
    if (modal) modal.addEventListener('click', (e) => e.stopPropagation());
    if (closeBtn) closeBtn.addEventListener('click', () => this.hide());
  }
}

customElements.define('diagnostics-modal', DiagnosticsModal);
