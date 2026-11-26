/**
 * One case of one run: what broke, a step by step replay (each step in plain English, its screenshot and
 * its result), the video, and tabs for console, network and trace. Server rendered: every control is a
 * link, so it works by keyboard and without script.
 */
import { existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import type { EvidenceV1, RunV1 } from '../../contracts/index.ts';
import { attention, button, chip, empty, html, pageHeader, type Html } from '../html.ts';
import { inside, type Store } from '../data.ts';
import { caseStatus, clock, duration, tabs, when, type Page } from '../layout.ts';
import { consolePanel, fileHref, networkPanel, tracePanel, videoPlayer } from './evidence.ts';
import { TRIGGER, brokePanel, caseHref, failedIndex, isFailure, issueFor, stepStates, type RunCase, type StepState } from './run-parts.ts';

const TABS = ['console', 'network', 'trace'] as const;
type Tab = (typeof TABS)[number];
const VIEWS = ['steps', 'video'] as const;
type View = (typeof VIEWS)[number];

export interface CaseQuery {
  step?: string;
  tab?: string;
  view?: string;
}

/** Reads the evidence, telling "none recorded" apart from "recorded but unreadable". */
function loadEvidence(store: Store, run: RunV1, c: RunCase): { found?: { bundle: EvidenceV1; base: string }; unreadable: boolean } {
  let found;
  try {
    found = store.evidence(run.id, c.test_id);
  } catch {
    found = undefined;
  }
  return { found, unreadable: !found && !!c.evidence_ref };
}

export const captionsHref = (runId: string, testId: string): string =>
  `/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(testId)}/captions.vtt`;

function stepList(run: RunV1, c: RunCase, bundle: EvidenceV1, states: StepState[], index: number, q: { tab: Tab; view: View }): Html {
  const items = bundle.steps.map((s, i) => {
    const st = states[i] ?? { status: '', label: 'Not run' };
    const href = caseHref(run.id, c.test_id, { step: String(i + 1), tab: q.tab === 'console' ? undefined : q.tab });
    const thumb = s.screenshot_path
      ? html`<img src="${fileHref(run.id, c.test_id, s.screenshot_path)}" alt="" loading="lazy" width="64" height="40">`
      : html`<span class="dash-replay-nothumb" aria-hidden="true"></span>`;
    return html`<li${st.status ? html` data-status="${st.status}"` : ''}>
<a href="${href}"${i === index && q.view === 'steps' ? html` aria-current="step"` : ''}>
<span class="dash-replay-n" aria-hidden="true">${i + 1}</span>
<span class="dash-replay-text"><span class="ui-visually-hidden">Step ${i + 1}: </span>${s.text}</span>
<span class="dash-replay-meta">${chip(st.label, st.status)}<span class="ui-num ui-muted">${duration(s.duration_ms)}</span></span>
${thumb}
</a>
</li>`;
  });
  return html`<section class="ui-card dash-replay-steps" aria-labelledby="steps-h">
<div class="ui-card-header"><h2 id="steps-h">Steps</h2><span class="ui-muted ui-num">${bundle.steps.length}</span></div>
<ol>${items}</ol>
</section>`;
}

function stage(store: Store, run: RunV1, c: RunCase, found: { bundle: EvidenceV1; base: string }, states: StepState[], index: number, q: { tab: Tab; view: View }): Html {
  const { bundle } = found;
  const step = bundle.steps[index];
  const st = states[index] ?? { status: '', label: 'Not run' };
  const n = bundle.steps.length;
  const viewTabs = tabs('Replay view', [
    { label: 'Step screenshots', href: caseHref(run.id, c.test_id, { step: String(index + 1), tab: q.tab === 'console' ? undefined : q.tab }), current: q.view === 'steps' },
    { label: bundle.video_path ? 'Video' : 'Video, none', href: caseHref(run.id, c.test_id, { step: String(index + 1), view: 'video', tab: q.tab === 'console' ? undefined : q.tab }), current: q.view === 'video' },
  ]);
  let body: Html;
  if (q.view === 'video') {
    body = videoPlayer(run.id, bundle, captionsHref(run.id, c.test_id));
  } else if (!step) {
    body = empty('No steps were recorded', 'The case ended before its first step.');
  } else if (!step.screenshot_path) {
    body = empty('No screenshot for this step');
  } else {
    const abs = normalize(join(found.base, step.screenshot_path));
    const present = inside(store.root, abs) && existsSync(abs);
    const src = fileHref(run.id, c.test_id, step.screenshot_path);
    body = present
      ? html`<figure class="dash-shot"><a href="${src}"><img src="${src}" alt="The page after step ${index + 1}: ${step.text}" width="640" height="400"></a>
<figcaption>The page after this step. Select it to open full size.</figcaption></figure>`
      : empty('The screenshot file is missing', `The bundle names ${step.screenshot_path}, but it is not on disk any more.`);
  }
  const prev = index > 0 ? caseHref(run.id, c.test_id, { step: String(index), tab: q.tab === 'console' ? undefined : q.tab }) : undefined;
  const next = index < n - 1 ? caseHref(run.id, c.test_id, { step: String(index + 2), tab: q.tab === 'console' ? undefined : q.tab }) : undefined;
  const pager = q.view === 'steps' && n > 1
    ? html`<nav class="dash-pager" aria-label="Step by step">
${prev ? html`<a class="ui-button" data-size="sm" rel="prev" href="${prev}">Previous step</a>` : html`<span class="ui-button" data-size="sm" aria-disabled="true">Previous step</span>`}
<span class="ui-muted ui-num">Step ${index + 1} of ${n}</span>
${next ? html`<a class="ui-button" data-size="sm" rel="next" href="${next}">Next step</a>` : html`<span class="ui-button" data-size="sm" aria-disabled="true">Next step</span>`}
</nav>`
    : '';
  const heading = q.view === 'video' ? 'Recording' : step ? `Step ${index + 1}: ${step.text}` : 'Replay';
  return html`<section class="ui-card dash-stage" aria-labelledby="stage-h">
<div class="ui-card-header dash-stage-head">
<div>
<h2 id="stage-h">${heading}</h2>
${q.view === 'steps' && step ? html`<p class="ui-muted">${chip(st.label, st.status)} <span class="ui-num">${duration(step.duration_ms)}, started ${clock(step.started_at)} UTC</span></p>` : ''}
</div>
</div>
${viewTabs}
<div class="ui-card-body">${body}</div>
${pager}
</section>`;
}

function detail(run: RunV1, c: RunCase, bundle: EvidenceV1, states: StepState[], index: number, q: { tab: Tab; view: View }): Html {
  const step = bundle.steps[index];
  const errors = step?.console.filter((e) => e.level === 'error').length ?? 0;
  const failedReq = step?.network.filter((r) => r.status === undefined || r.status >= 400).length ?? 0;
  const href = (t: Tab) => caseHref(run.id, c.test_id, { step: String(index + 1), tab: t === 'console' ? undefined : t, view: q.view === 'video' ? 'video' : undefined });
  const bar = tabs(`Evidence for step ${index + 1}`, [
    { label: errors ? `Console, ${errors} ${errors === 1 ? 'error' : 'errors'}` : 'Console', href: href('console'), current: q.tab === 'console', count: errors ? undefined : (step?.console.length ?? 0) },
    { label: failedReq ? `Network, ${failedReq} failed` : 'Network', href: href('network'), current: q.tab === 'network', count: failedReq ? undefined : (step?.network.length ?? 0) },
    { label: 'Trace', href: href('trace'), current: q.tab === 'trace' },
  ]);
  const panel = q.tab === 'network' ? networkPanel(step) : q.tab === 'trace' ? tracePanel(run.id, bundle, states, index) : consolePanel(step);
  const scope = q.tab === 'trace' ? 'All steps of this case.' : `Step ${index + 1}: ${step?.text ?? ''}`;
  return html`<section class="ui-card dash-detail" aria-labelledby="detail-h">
<div class="ui-card-header"><h2 id="detail-h">Evidence</h2><span class="ui-muted">${scope}</span></div>
${bar}
<div class="ui-card-body">${panel}</div>
</section>`;
}

const pick = <T extends string>(all: readonly T[], v: string | undefined, fallback: T): T => (all as readonly string[]).includes(v ?? '') ? (v as T) : fallback;

export function evidencePage(store: Store, runId: string, testId: string, query: CaseQuery | string = {}): Page | undefined {
  const q: CaseQuery = typeof query === 'string' ? { step: query } : query;
  const run = store.run(runId);
  const c = run?.cases.find((x) => x.test_id === testId);
  if (!run || !c) return undefined;
  const test = store.tests().find((t) => t.id === testId);
  const cs = caseStatus(c.status);
  const title = test?.title ?? testId;
  const crumbs = [
    { label: 'Runs', href: '/runs' },
    { label: run.id, href: `/runs/${encodeURIComponent(run.id)}` },
    { label: testId },
  ];
  const { found, unreadable } = loadEvidence(store, run, c);
  const facts = html`${chip(cs.label, cs.status)} <span class="ui-mono">${testId}</span> <span class="ui-muted">in <a href="/runs/${encodeURIComponent(run.id)}">${run.id}</a>, ${(TRIGGER[run.trigger] ?? run.trigger).toLowerCase()}${c.duration_ms === undefined ? '' : `, ${duration(c.duration_ms)}`}, started ${when(run.started_at)} UTC${c.cache_hit === undefined ? '' : c.cache_hit ? ', replayed from cache' : ', run live'}</span>`;
  const header = pageHeader(title, facts, button({ label: 'Case history', href: `/cases/${encodeURIComponent(testId)}`, variant: 'secondary', size: 'sm' }));
  const base = { title: `${title} in ${run.id}`, section: '/runs', crumbs };

  if (!found) {
    let state: Html;
    if (c.status === 'queued') state = empty('Waiting to start', 'This case is queued. Its steps appear here once it starts.', { label: 'Back to the run', href: `/runs/${encodeURIComponent(run.id)}` });
    else if (c.status === 'running') state = html`${attention('Running now', 'Steps appear here as they finish. Reload the page to see the latest.', 'wait')}${skeleton()}`;
    else if (unreadable) state = attention('The evidence for this case could not be read', 'The bundle file is missing or does not match evidence.v1. Run the case again to record a new one.', 'fail');
    else state = empty('No evidence for this case', 'The run did not record a bundle for it. Evidence is written when the case runs in a browser.');
    return { ...base, body: html`${header}${state}` };
  }

  const { bundle } = found;
  const states = stepStates(c, bundle.steps);
  const at = failedIndex(c, bundle.steps);
  const wanted = Number.parseInt(q.step ?? '', 10);
  const index = Number.isInteger(wanted) && wanted >= 1 && wanted <= bundle.steps.length ? wanted - 1 : Math.max(at, c.status === 'running' ? bundle.steps.length - 1 : 0);
  const view = pick(VIEWS, q.view, 'steps');
  const tab = pick(TABS, q.tab, 'console');
  const qq = { tab, view };
  const message = store.messages(run.id)[testId];

  const top = isFailure(c.status)
    ? brokePanel({ run, c, test, steps: bundle.steps, message, issue: issueFor(store, run.id, testId) })
    : c.status === 'running'
      ? attention('Running now', `${bundle.steps.length} ${bundle.steps.length === 1 ? 'step' : 'steps'} so far. Reload the page to see the latest.`, 'wait')
      : '';
  const body = bundle.steps.length
    ? html`<div class="dash-replay">
${stepList(run, c, bundle, states, index, qq)}
<div class="ui-stack">
${stage(store, run, c, found, states, index, qq)}
${detail(run, c, bundle, states, index, qq)}
</div>
</div>`
    : empty('No steps were recorded', 'The case ended before its first step. The trace, if any, may say why.');
  return { ...base, body: html`${header}
${top}
${body}` };
}

/** A calm placeholder in the shape of the replay, shown while a case has no steps yet. */
function skeleton(): Html {
  const rows = [1, 2, 3].map(() => html`<li><span></span><span></span></li>`);
  return html`<div class="dash-skeleton" aria-hidden="true"><ol>${rows}</ol><div></div></div>`;
}
