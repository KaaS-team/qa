/**
 * The run detail (ticket B02): the run header with the Langfuse trace link and a share link, its cases, and for the
 * open case the video, the step trace, the step's screenshot, and its console and network logs. All state is in
 * the URL, so the share link opens the same run, case, step and tab.
 */
import { getJson } from '../../lib/api.ts';
import { chip, fill, h, problem } from './dom.ts';
import {
  ago,
  casePath,
  detailFrom,
  detailHref,
  duration,
  label,
  nameOf,
  posterOf,
  pickCase,
  pickStep,
  runViewPath,
  shareUrl,
  shortSha,
  tone,
  type CaseBody,
  type DetailState,
  type RunViewBody,
  type StepView,
} from './model.ts';

const head = document.querySelector<HTMLElement>('[data-run-head]');
const casesEl = document.querySelector<HTMLElement>('[data-run-cases]');
const caseEl = document.querySelector<HTMLElement>('[data-run-case]');
const shareBtn = document.querySelector<HTMLButtonElement>('[data-run-share]');
const shareOut = document.querySelector<HTMLInputElement>('[data-run-share-url]');
const shareMsg = document.querySelector<HTMLElement>('[data-run-share-msg]');

let state: DetailState = detailFrom(location.search);
let view: RunViewBody | undefined;
let current: CaseBody | undefined;

function go(next: Partial<DetailState>, push = true): void {
  state = { ...state, ...next };
  const href = detailHref(state);
  if (push) history.pushState(null, '', href);
  else history.replaceState(null, '', href);
  if (shareOut) shareOut.value = shareUrl(location.origin, state);
}

function meta(k: string, v: Node | string): HTMLElement {
  return h('div', {}, h('dt', {}, k), h('dd', {}, v));
}

function drawHead(v: RunViewBody): void {
  if (!head) return;
  const r = v.run;
  document.title = `${r.id} · Runs · Agentic QA`;
  const trace = v.trace.url
    ? h('a', { class: 'rn-btn', href: v.trace.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open Langfuse trace')
    : h('span', { class: 'rn-muted', title: 'Set observe.langfuse in kaas-qa.config.json to trace model calls.' }, 'Langfuse tracing is off');
  fill(
    head,
    h('div', { class: 'rn-title' }, h('h2', {}, r.id), chip(tone(r.outcome), label(r.outcome)), trace),
    h(
      'dl',
      { class: 'rn-meta' },
      meta('Tests', `${r.passed} of ${r.total} passed${r.failed ? `, ${r.failed} failed` : ''}`),
      meta('Trigger', nameOf(r.trigger)),
      meta('Mode', nameOf(r.mode)),
      meta('Target', h('a', { href: r.target_url, rel: 'noopener noreferrer', target: '_blank' }, r.target_url)),
      meta('Commit', h('span', { class: 'rn-mono', title: r.commit }, shortSha(r.commit))),
      meta('Cache', label(r.cache_mode)),
      meta('Started', h('time', { datetime: r.started_at, title: r.started_at }, ago(r.started_at))),
      meta('Took', duration(r.duration_ms) || 'Still running'),
    ),
  );
}

function drawCases(v: RunViewBody): void {
  if (!casesEl) return;
  const items = v.cases.map((c) => {
    const on = c.test_id === state.test;
    return h(
      'li',
      {},
      h(
        'a',
        { class: on ? 'rn-case on' : 'rn-case', href: detailHref({ run: state.run, test: c.test_id }), 'aria-current': on ? 'true' : null, 'data-case': c.test_id },
        h('span', { class: 'rn-case-top' }, chip(tone(c.status), label(c.status)), h('span', { class: 'rn-case-id' }, c.test_id), h('span', { class: 'rn-muted rn-num' }, duration(c.duration_ms))),
        c.what_broke ? h('span', { class: 'rn-broke' }, c.what_broke) : null,
        c.has_evidence ? null : h('span', { class: 'rn-muted' }, 'No evidence recorded'),
      ),
    );
  });
  fill(casesEl, h('h2', { class: 'rn-h' }, 'Cases'), v.cases.length ? h('ul', { class: 'rn-cases' }, items) : problem('No cases', 'This run recorded no cases.'));
}

function logTable(step: StepView): HTMLElement {
  if (state.tab === 'network') {
    if (!step.network.length) return h('p', { class: 'rn-muted rn-pad' }, 'No network requests in this step.');
    return h(
      'div',
      { class: 'rn-scroll' },
      h(
        'table',
        { class: 'rn-table rn-log' },
        h('thead', {}, h('tr', {}, ['Method', 'Status', 'URL', 'Took', ''].map((t) => h('th', { scope: 'col' }, t)))),
        h(
          'tbody',
          {},
          step.network.map((n) =>
            h(
              'tr',
              { class: typeof n.status === 'number' && n.status >= 400 ? 'rn-row-bad' : null },
              h('td', { class: 'rn-mono' }, n.method),
              h('td', { class: 'rn-mono' }, n.status ?? 'none'),
              h('td', { class: 'rn-mono rn-url' }, n.url),
              h('td', { class: 'rn-num' }, duration(n.duration_ms)),
              h('td', { class: 'rn-muted' }, n.redacted ? 'Redacted' : ''),
            ),
          ),
        ),
      ),
    );
  }
  if (!step.console.length) return h('p', { class: 'rn-muted rn-pad' }, 'No console output in this step.');
  return h(
    'ol',
    { class: 'rn-console' },
    step.console.map((c) => h('li', { class: `rn-lv-${c.level}` }, h('span', { class: 'rn-lv' }, c.level), h('span', { class: 'rn-mono' }, c.text))),
  );
}

function drawStep(body: CaseBody, root: HTMLElement): void {
  const step = body.steps.find((s) => s.index === state.step);
  if (!step) {
    root.replaceChildren(h('p', { class: 'rn-muted rn-pad' }, 'This case recorded no steps.'));
    return;
  }
  const tab = (id: 'console' | 'network', text: string, n: number) =>
    h(
      'a',
      { role: 'tab', class: state.tab === id ? 'rn-tab on' : 'rn-tab', 'aria-selected': state.tab === id ? 'true' : 'false', href: detailHref({ ...state, tab: id }), 'data-tab': id },
      `${text} `,
      h('span', { class: 'rn-muted' }, n),
    );
  root.replaceChildren(
    h('h3', { class: 'rn-h' }, `Step ${step.index + 1}`),
    h('p', { class: 'rn-said' }, step.text),
    step.screenshot_url
      ? h('figure', { class: 'rn-shot' }, h('img', { src: step.screenshot_url, alt: `Screenshot after step ${step.index + 1}: ${step.text}`, loading: 'lazy' }))
      : h('p', { class: 'rn-muted' }, 'No screenshot for this step.'),
    h('div', { class: 'rn-tabs', role: 'tablist', 'aria-label': 'Step logs' }, tab('console', 'Console', step.console.length), tab('network', 'Network', step.network.length)),
    h('div', { role: 'tabpanel', class: 'rn-panel' }, logTable(step)),
  );
}

function drawCase(body: CaseBody): void {
  if (!caseEl) return;
  const stepBox = h('div', { class: 'rn-step', 'data-run-step': '' });
  const steps = body.steps.map((s) => {
    const on = s.index === state.step;
    return h(
      'li',
      {},
      h(
        'a',
        { class: on ? 'rn-stepl on' : 'rn-stepl', href: detailHref({ ...state, step: s.index }), 'aria-current': on ? 'step' : null, 'data-step': s.index },
        h('span', { class: 'rn-n' }, s.index + 1),
        h('span', { class: 'rn-said' }, s.text),
        h('span', { class: 'rn-muted rn-num' }, duration(s.duration_ms)),
        s.errors ? h('span', { class: 'rn-chip rn-bad' }, `${s.errors} ${s.errors === 1 ? 'error' : 'errors'}`) : null,
      ),
    );
  });
  fill(
    caseEl,
    h('div', { class: 'rn-title' }, h('h2', {}, body.test_id), chip(tone(body.case.status), label(body.case.status)), body.trace_url ? h('a', { class: 'rn-btn', href: body.trace_url, download: '' }, 'Download Playwright trace') : null),
    body.what_broke ? h('div', { class: 'rn-whatbroke', role: 'note' }, h('strong', {}, 'What broke: '), body.what_broke) : null,
    body.video_url ? h('video', { class: 'rn-video', src: body.video_url, poster: posterOf(body), controls: true, preload: 'metadata', 'aria-label': `Recording of ${body.test_id}` }) : h('p', { class: 'rn-muted' }, 'No video for this case.'),
    h('div', { class: 'rn-split' }, h('section', { 'aria-label': 'Step trace' }, h('h3', { class: 'rn-h' }, 'What the agent did'), h('ol', { class: 'rn-steps' }, steps)), stepBox),
  );
  drawStep(body, stepBox);
}

async function openCase(test: string): Promise<void> {
  if (!caseEl || !view) return;
  const row = view.cases.find((c) => c.test_id === test);
  if (!row) {
    fill(caseEl, problem('No case selected', 'Pick a case on the left.'));
    return;
  }
  if (!row.has_evidence) {
    current = undefined;
    fill(caseEl, h('div', { class: 'rn-title' }, h('h2', {}, row.test_id), chip(tone(row.status), label(row.status))), problem('No evidence for this case', row.what_broke ?? 'The run kept no steps, screenshots or logs for it.'));
    return;
  }
  caseEl.setAttribute('aria-busy', 'true');
  const res = await getJson<CaseBody>(casePath(state.run, test));
  if (state.test !== test) return;
  if (!res.ok) {
    fill(caseEl, problem('Evidence could not load', res.message));
    return;
  }
  current = res.data;
  go({ step: pickStep(current.steps, state.step) }, false);
  drawCase(current);
}

async function main(): Promise<void> {
  if (!head) return;
  if (!state.run) {
    fill(head, problem('No run selected', 'Open a run from the runs list.'));
    casesEl?.replaceChildren();
    caseEl?.replaceChildren();
    return;
  }
  const res = await getJson<RunViewBody>(runViewPath(state.run));
  if (!res.ok) {
    fill(head, problem(res.status === 404 ? 'Run not found' : 'The run could not load', res.status === 404 ? `No run is called ${state.run}.` : res.message));
    casesEl?.replaceChildren();
    caseEl?.replaceChildren();
    return;
  }
  view = res.data;
  go({ test: pickCase(view.cases, state.test) }, false);
  drawHead(view);
  drawCases(view);
  await openCase(state.test);
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element).closest('a');
  if (!a) return;
  const test = a.getAttribute('data-case');
  const step = a.getAttribute('data-step');
  const tab = a.getAttribute('data-tab');
  if (test !== null && view) {
    e.preventDefault();
    go({ test, step: null, tab: 'console' });
    if (view) drawCases(view);
    void openCase(test);
  } else if ((step !== null || tab !== null) && current) {
    e.preventDefault();
    go(step !== null ? { step: Number(step) } : { tab: tab === 'network' ? 'network' : 'console' });
    drawCase(current);
    if (tab !== null) caseEl?.querySelector<HTMLElement>(`[data-tab="${tab === 'network' ? 'network' : 'console'}"]`)?.focus();
  }
});

window.addEventListener('popstate', () => {
  state = detailFrom(location.search);
  void main();
});

shareBtn?.addEventListener('click', async () => {
  const url = shareUrl(location.origin, state);
  if (shareOut) shareOut.value = url;
  try {
    await navigator.clipboard.writeText(url);
    if (shareMsg) shareMsg.textContent = 'Link copied.';
  } catch {
    shareOut?.select();
    if (shareMsg) shareMsg.textContent = 'Copy the selected link.';
  }
});

if (shareOut) shareOut.value = shareUrl(location.origin, state);
void main();
