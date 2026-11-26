/**
 * Pieces the run page and the case result page share: what state each step ended in, the step strip,
 * the issue a failure opened, and the "what broke" panel.
 */
import type { EvidenceV1, RunV1, TestV1 } from '../../contracts/index.ts';
import type { Issue } from '../../mcp/jobs.ts';
import { button, chip, html, type Html, type Status } from '../html.ts';
import type { Store } from '../data.ts';
import { hrefWith } from '../layout.ts';

export type RunCase = RunV1['cases'][number];
export type Step = EvidenceV1['steps'][number];

export const isFailure = (status: string): boolean => status === 'failed' || status === 'error';

export const caseHref = (runId: string, testId: string, params: Record<string, string | undefined> = {}): string =>
  hrefWith(`/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(testId)}`, params);

export interface StepState {
  status: Status;
  label: string;
}

/**
 * What each recorded step ended as. A failed case fails at its last recorded step, the steps before it
 * passed. A running case is still on its last step. A passed case passed every step.
 */
export function stepStates(c: RunCase, steps: Step[]): StepState[] {
  const last = steps.length - 1;
  const pass: StepState = { status: 'pass', label: 'Passed' };
  return steps.map((_, i) => {
    if (isFailure(c.status)) return i === last ? { status: 'fail', label: 'Failed' } : pass;
    if (c.status === 'running') return i === last ? { status: 'wait', label: 'Running' } : pass;
    if (c.status === 'passed') return pass;
    return { status: '', label: 'Not run' };
  });
}

/** The step a failure happened at, as an index, or -1. */
export const failedIndex = (c: RunCase, steps: Step[]): number => (isFailure(c.status) && steps.length ? steps.length - 1 : -1);

/** One mark per step, coloured by result, with the count in words so colour is never the only signal. */
export function stepStrip(c: RunCase, steps: Step[] | undefined, planned?: number): Html {
  if (!steps || steps.length === 0) {
    return planned ? html`<span class="ui-muted">${planned} steps, none recorded</span>` : html`<span class="ui-muted">None recorded</span>`;
  }
  const states = stepStates(c, steps);
  const passed = states.filter((s) => s.status === 'pass').length;
  const failed = states.filter((s) => s.status === 'fail').length;
  const total = Math.max(planned ?? 0, steps.length);
  const words = `${passed} of ${total} steps passed${failed ? `, step ${steps.length} failed` : ''}`;
  const marks = states.map((s) => html`<span${s.status ? html` data-status="${s.status}"` : ''}></span>`);
  const unrun = Array.from({ length: total - steps.length }, () => html`<span></span>`);
  return html`<span class="dash-strip"><span class="dash-strip-marks" aria-hidden="true">${marks}${unrun}</span><span class="ui-num">${passed}/${total}</span><span class="ui-visually-hidden">${words}</span></span>`;
}

/** The issue this failure opened, or an open issue for the same test. */
export function issueFor(store: Store, runId: string, testId: string): Issue | undefined {
  const all = store.issues();
  return all.find((i) => i.run_id === runId && i.test_id === testId) ?? all.find((i) => i.test_id === testId && i.status === 'open');
}

const ISSUE_STATUS: Record<Issue['status'], { label: string; status: Status }> = {
  open: { label: 'Open', status: 'fail' },
  fixed: { label: 'Fixed', status: 'pass' },
  'wont-fix': { label: 'Will not fix', status: '' },
};

/** Run messages read 'Step 5, "Confirm the order": what happened.' The part after the colon is what happened. */
export function actualFrom(message: string | undefined): string | undefined {
  if (!message) return undefined;
  const m = /^Step \d+, "[^"]*":\s*(.+)$/s.exec(message);
  const text = (m?.[1] ?? message).trim();
  return text ? text[0]?.toUpperCase() + text.slice(1) : undefined;
}

export interface Broke {
  run: RunV1;
  c: RunCase;
  test?: TestV1;
  steps: Step[];
  message?: string;
  issue?: Issue;
  /** Show the case name as the panel title, for the run page where several can fail. */
  named?: boolean;
  /** Offer a link to the replay. */
  replay?: boolean;
}

/** The "what broke" panel: the failing step, expected against actual, what the browser saw, and the issue. */
export function brokePanel(b: Broke): Html {
  const at = failedIndex(b.c, b.steps);
  const step = at >= 0 ? b.steps[at] : undefined;
  const id = `broke-${b.c.test_id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const title = b.named ? (b.test?.title ?? b.c.test_id) : 'What broke';
  const expected = [
    ...(step ? [`Step ${at + 1} completes: ${step.text}.`] : []),
    ...(b.test?.expectations ?? []),
  ];
  const actual = actualFrom(b.message) ?? `The case ended as ${b.c.status} without a message.`;
  const errors = step?.console.filter((e) => e.level === 'error') ?? [];
  const badRequests = step?.network.filter((n) => n.status === undefined || n.status >= 400) ?? [];
  const signals: Html[] = [
    ...badRequests.map((n) => html`<li><span class="ui-mono">${n.method} ${pathOf(n.url)}</span> answered ${n.status === undefined ? 'nothing' : String(n.status)}</li>`),
    ...errors.map((e) => html`<li><span class="ui-mono">${e.text}</span></li>`),
  ];
  const issue = b.issue
    ? html`<a href="/issues/${encodeURIComponent(b.issue.id)}">${b.issue.title}</a> ${chip(ISSUE_STATUS[b.issue.status].label, ISSUE_STATUS[b.issue.status].status)}`
    : html`<span class="ui-muted">None yet</span>`;
  const stepLink = step
    ? html`<a href="${caseHref(b.run.id, b.c.test_id, { step: String(at + 1) })}">Step ${at + 1} of ${b.steps.length}: ${step.text}</a>`
    : html`<span class="ui-muted">No steps were recorded.</span>`;
  return html`<section class="dash-broke" aria-labelledby="${id}">
<header class="dash-broke-head">
<div>
<p class="dash-broke-kicker">${chip(b.c.status === 'error' ? 'Error' : 'Failed', 'fail')}${b.named ? html` <span class="ui-mono ui-muted">${b.c.test_id}</span>` : ''}</p>
<h2 id="${id}">${title}</h2>
</div>
<div class="dash-broke-actions">
<p class="dash-broke-issue"><span class="ui-muted">Issue</span> ${issue}</p>
${b.replay ? button({ label: 'Open replay', href: caseHref(b.run.id, b.c.test_id), size: 'sm' }) : ''}
</div>
</header>
<dl class="dash-broke-grid">
<div><dt>Failing step</dt><dd>${stepLink}</dd></div>
<div><dt>Expected</dt><dd>${expected.length ? html`<ul>${expected.map((e) => html`<li>${e}</li>`)}</ul>` : html`<span class="ui-muted">The test lists no expectations.</span>`}</dd></div>
<div><dt>Actual</dt><dd class="dash-broke-actual">${actual}</dd></div>
${signals.length ? html`<div><dt>What the browser saw</dt><dd><ul>${signals}</ul></dd></div>` : ''}
</dl>
</section>`;
}

/** The path of a URL with its query string hidden: it can carry tokens even after redaction marks it. */
export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search ? '?…' : ''}`;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

/** How a run started, in words. */
export const TRIGGER: Record<string, string> = { pr: 'Pull request run', schedule: 'Scheduled run', manual: 'Manual run', mcp: 'Agent run' };
