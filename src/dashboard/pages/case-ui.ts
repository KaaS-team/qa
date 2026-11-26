/**
 * View pieces the case pages share: the pass-rate strip, the flaky flag, and the stylesheet for them.
 * The CSS uses ui tokens only and is served at /_ui/cases.css by routes-cases.ts.
 */
import { chip, html, type Html } from '../html.ts';
import { caseStatus, duration, when } from '../layout.ts';
import type { CaseResult, CaseView } from './case-data.ts';

const STRIP_STATUS: Record<string, 'pass' | 'fail' | 'wait' | ''> = { passed: 'pass', failed: 'fail', error: 'fail', running: 'wait', queued: 'wait' };

/**
 * The last `n` results as a row of cells, oldest on the left. Colour is backed by a shape (failed cells
 * are full height, passed cells shorter) and by the text summary screen readers get.
 */
export function strip(results: CaseResult[], n: number, size: 'sm' | 'lg' = 'sm'): Html {
  const shown = results.slice(0, n).reverse();
  const passed = shown.filter((r) => r.status === 'passed').length;
  const failed = shown.filter((r) => r.status === 'failed' || r.status === 'error').length;
  if (shown.length === 0) return html`<span class="ui-muted">No runs yet</span>`;
  const label = `Last ${shown.length} ${shown.length === 1 ? 'result' : 'results'}: ${passed} passed, ${failed} failed`;
  const pad = Array.from({ length: Math.max(0, n - shown.length) }, () => html`<span class="case-strip-cell" aria-hidden="true"></span>`);
  const cells = shown.map((r) => {
    const s = STRIP_STATUS[r.status] ?? '';
    return html`<span class="case-strip-cell"${s ? html` data-status="${s}"` : ''} title="${r.run.id}: ${caseStatus(r.status).label}, ${when(r.run.started_at)} UTC${r.duration_ms !== undefined ? `, ${duration(r.duration_ms)}` : ''}"></span>`;
  });
  return html`<span class="case-strip" data-size="${size}" role="img" aria-label="${label}">${pad}${cells}</span>`;
}

export function flags(c: CaseView): Html {
  return html`${c.quarantined ? chip('Quarantined', 'wait') : c.flips ? chip('Flaky', 'wait') : ''}`;
}

export function rate(c: CaseView): string {
  return c.finished.length ? `${Math.round((c.passed / c.finished.length) * 100)}%` : '–';
}

export const CASES_CSS = `/* Case pages: filter bar, pass-rate strip, spec code, the New test form. Tokens only, no raw colours. */

.case-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--ui-space-3);
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface);
}
.case-filters .ui-field {
  flex: 1 1 160px;
  max-width: 220px;
}
.case-filters .case-search {
  flex: 1 1 280px;
  max-width: none;
}
.case-filters .ui-check {
  min-height: 32px;
}
.case-filters-actions {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
}
.case-count {
  color: var(--ui-muted);
  font-size: var(--ui-type-sm);
}

.case-name {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.case-name a {
  color: var(--ui-text);
  font-weight: 500;
  text-decoration: none;
}
.case-name a:hover {
  text-decoration: underline;
}
.case-name .ui-mono {
  color: var(--ui-muted);
  font-size: var(--ui-type-xs);
}

.case-strip {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 16px;
  vertical-align: middle;
}
.case-strip-cell {
  width: 6px;
  height: 10px;
  border-radius: 2px;
  background: var(--ui-border);
}
.case-strip-cell[data-status='pass'] {
  background: var(--ui-pass);
}
.case-strip-cell[data-status='fail'] {
  height: 16px;
  background: var(--ui-fail);
}
.case-strip-cell[data-status='wait'] {
  background: var(--ui-wait);
}
.case-strip[data-size='lg'] {
  gap: 3px;
  height: 28px;
}
.case-strip[data-size='lg'] .case-strip-cell {
  width: 14px;
  height: 18px;
  border-radius: var(--ui-radius-sm);
}
.case-strip[data-size='lg'] .case-strip-cell[data-status='fail'] {
  height: 28px;
}
@media (max-width: 600px) {
  .case-strip[data-size='lg'] {
    gap: 2px;
  }
  .case-strip[data-size='lg'] .case-strip-cell {
    width: 10px;
  }
}
.case-rate {
  display: inline-flex;
  align-items: flex-end;
  line-height: 16px;
  gap: var(--ui-space-2);
}

.case-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--ui-space-2);
}
.case-run {
  display: flex;
  align-items: flex-end;
  gap: var(--ui-space-2);
}
.case-run .ui-field {
  width: 280px;
}

.case-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: var(--ui-space-3);
}
.case-stats .ui-stat-value {
  font-size: var(--ui-type-xl);
}
.case-recent {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-3);
}
.case-legend {
  display: flex;
  gap: var(--ui-space-3);
  color: var(--ui-muted);
  font-size: var(--ui-type-xs);
}
.case-legend span {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-1);
}

.case-cols {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--ui-space-4);
  align-items: start;
}
@media (max-width: 1100px) {
  .case-cols {
    grid-template-columns: minmax(0, 1fr);
  }
}

.case-doc {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  font-size: var(--ui-type-sm);
}
.case-doc h3 {
  margin-bottom: var(--ui-space-2);
  color: var(--ui-muted);
  font-size: var(--ui-type-xs);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.case-doc ol {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  padding-left: var(--ui-space-5);
  list-style: decimal;
}
.case-doc ul {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  padding-left: var(--ui-space-5);
  list-style: disc;
}
.case-tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-1);
}

.case-code {
  max-height: 520px;
  margin: 0;
  padding: var(--ui-space-3) var(--ui-space-4);
  overflow: auto;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-raised);
  color: var(--ui-text);
  font-family: var(--ui-font-mono);
  font-size: var(--ui-type-xs);
  line-height: 1.6;
  white-space: pre;
}
.case-code[data-wrap] {
  max-height: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.case-code-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-2);
  color: var(--ui-muted);
  font-size: var(--ui-type-xs);
}

.case-new {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--ui-space-4);
  align-items: start;
}
@media (max-width: 1100px) {
  .case-new {
    grid-template-columns: minmax(0, 1fr);
  }
}
.case-new .ui-form {
  max-width: none;
}
.case-new-pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--ui-space-3);
  align-self: stretch;
}
.case-new textarea.case-steps {
  min-height: 160px;
}
.case-new-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2);
}
.case-preview {
  position: sticky;
  top: var(--ui-space-4);
}
.case-errors ul {
  padding-left: var(--ui-space-5);
  list-style: disc;
}
.case-errors ul {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
}
.case-errors a {
  display: inline-block;
  min-height: 24px;
  padding: 2px 0;
  color: inherit;
}
`;
