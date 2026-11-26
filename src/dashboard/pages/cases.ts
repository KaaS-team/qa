/**
 * Cases (one per test) and issues. The case list has search and filters; the case page shows the
 * plain-English test, its compiled Playwright spec, run history with a pass-rate strip, and Run now.
 */
import type { Issue } from '../../mcp/jobs.ts';
import { attention, button, chip, empty, html, pageHeader, stat, table, type Html, type Row, type Status } from '../html.ts';
import type { Store } from '../data.ts';
import { card, caseStatus, duration, hrefWith, tabs, when, type Page } from '../layout.ts';
import { applyFilters, caseSpec, caseView, caseViews, listStatus, readGoal, type CaseFilters, type CaseView } from './case-data.ts';
import { flags, rate, strip } from './case-ui.ts';

export const CASE_STYLES = ['cases.css'];

const STATUS_OPTIONS: { value: CaseFilters['status']; label: string }[] = [
  { value: '', label: 'Any result' },
  { value: 'failed', label: 'Failing' },
  { value: 'passed', label: 'Passing' },
  { value: 'running', label: 'Running' },
  { value: 'never', label: 'Never run' },
];

const option = (value: string, label: string, current: string) => html`<option value="${value}"${value === current ? html` selected` : ''}>${label}</option>`;

function filterBar(f: CaseFilters, features: { flow: string; name: string }[]): Html {
  const active = !!(f.q || f.status || f.feature || f.flaky);
  return html`<form class="case-filters" method="get" action="/cases" role="search" aria-label="Filter cases">
<div class="ui-field case-search"><label for="case-q">Search</label><input class="ui-input" id="case-q" name="q" type="search" value="${f.q}" placeholder="Title, id, tag or step" autocomplete="off"></div>
<div class="ui-field"><label for="case-status">Last result</label><select class="ui-input" id="case-status" name="status">${STATUS_OPTIONS.map((o) => option(o.value, o.label, f.status))}</select></div>
<div class="ui-field"><label for="case-feature">Feature</label><select class="ui-input" id="case-feature" name="feature">${option('', 'All features', f.feature)}${features.map((x) => option(x.flow, x.name, f.feature))}</select></div>
<label class="ui-check"><input type="checkbox" name="flaky" value="1"${f.flaky ? html` checked` : ''}> Flaky only</label>
<div class="case-filters-actions">${button({ label: 'Apply', variant: 'secondary', type: 'submit' })}${active ? button({ label: 'Clear', href: '/cases', variant: 'ghost' }) : ''}</div>
</form>`;
}

export function casesPage(store: Store, f: CaseFilters = { q: '', status: '', feature: '', flaky: false }): Page {
  const all = caseViews(store);
  const shown = applyFilters(all, f);
  const features = [...new Map(all.filter((c) => c.flow).map((c) => [c.flow, c.feature])).entries()].map(([flow, name]) => ({ flow, name })).sort((a, b) => a.name.localeCompare(b.name));
  const count = (s: ReturnType<typeof listStatus>) => all.filter((c) => listStatus(c) === s).length;
  const rows: Row[] = shown.map((c) => {
    const s = caseStatus(c.active && !c.last ? c.active.status : (c.last?.status ?? 'never run'));
    return {
      status: s.status || undefined,
      cells: [
        html`<div class="case-name"><a href="/cases/${encodeURIComponent(c.id)}">${c.title}</a><span class="ui-mono">${c.id}</span></div>`,
        c.feature || '–',
        { content: html`${chip(s.label, s.status)}${c.active && c.last ? html` ${chip('Running', 'wait')}` : ''}${c.flaky ? html` ${flags(c)}` : ''}`, wrap: true },
        { content: html`<span class="case-rate">${strip(c.results.filter((r) => r.status !== 'queued' && r.status !== 'running'), 10)}<span class="ui-num">${rate(c)}</span></span>` },
        { content: String(c.finished.length), num: true },
        { content: duration(c.avg_ms), num: true },
        when(c.last?.run.started_at),
      ],
    };
  });
  const filtered = !!(f.q || f.status || f.feature || f.flaky);
  const whenEmpty = all.length
    ? empty('No cases match', 'Try fewer words, or clear the filters.', { label: 'Clear filters', href: '/cases' })
    : empty('No cases yet', 'Write your first test in plain English. It is saved to qa/ as a .qa.md file.', { label: 'New test', href: '/cases/new', variant: 'primary' });
  const summary = html`<p class="case-count" role="status">${filtered ? `Showing ${shown.length} of ${all.length} cases` : `${all.length} ${all.length === 1 ? 'case' : 'cases'}`} · ${count('failed')} failing · ${count('passed')} passing · ${all.filter((c) => c.flaky).length} flaky · ${count('never')} never run</p>`;
  return {
    title: 'Cases',
    section: '/cases',
    styles: CASE_STYLES,
    crumbs: [{ label: 'Cases' }],
    body: html`${pageHeader('Cases', 'Every plain-English test, with its latest result and how often it passes.', button({ label: 'New test', href: '/cases/new', variant: 'primary' }))}
${all.length ? html`${filterBar(f, features)}
${summary}` : ''}
${table(
  'Cases',
  [{ label: 'Case' }, { label: 'Feature', wide: true }, { label: 'Last result' }, { label: 'Last 10 runs', wide: true }, { label: 'Runs', wide: true, num: true }, { label: 'Avg time', wide: true, num: true }, { label: 'Last run (UTC)', wide: true }],
  rows,
  whenEmpty,
)}`,
  };
}

export interface CasePageOptions {
  /** A notice from the page that sent the person here. */
  saved?: boolean;
  /** Why Run now did not start, with the URL the person typed. */
  runError?: string;
  url?: string;
}

function runForm(c: CaseView, o: CasePageOptions): Html {
  if (!c.test) return html``;
  const target = o.url ?? c.results[0]?.run.target_url ?? '';
  const invalid = !!o.runError;
  return html`<form class="case-run" method="post" action="/cases/${encodeURIComponent(c.id)}/run" novalidate>
<div class="ui-field"><label for="run-url">App URL</label><input class="ui-input" id="run-url" name="url" type="url" required value="${target}" placeholder="https://preview.example.com"${invalid ? html` aria-invalid="true" aria-describedby="run-url-error"` : ''}>${invalid ? html`<p class="ui-field-error" id="run-url-error">${o.runError}</p>` : ''}</div>
${c.active ? html`<button class="ui-button" type="submit" data-variant="primary" disabled>Running</button>` : button({ label: 'Run now', variant: 'primary', type: 'submit' })}
</form>`;
}

function testCard(store: Store, c: CaseView): Html {
  const t = c.test;
  if (!t) return card('Test', empty('The test file is gone', 'This case shows in past runs, but its .qa.md file is not in qa/ any more.'));
  const goal = readGoal(store.root, t.source);
  return card(
    'Test',
    html`<div class="ui-card-body case-doc">
${goal ? html`<section><h3>Goal</h3><p>${goal}</p></section>` : ''}
${t.preconditions.length ? html`<section><h3>Before it starts</h3><ul>${t.preconditions.map((p) => html`<li>${p}</li>`)}</ul></section>` : ''}
<section><h3>Steps</h3><ol>${t.steps.map((s) => html`<li>${s.text}${s.data_ref ? html` <span class="ui-chip">data: ${s.data_ref}</span>` : ''}</li>`)}</ol></section>
<section><h3>Expect</h3><ul>${t.expectations.map((e) => html`<li>${e}</li>`)}</ul></section>
${t.tags.length ? html`<section><h3>Tags</h3><div class="case-tags">${t.tags.map((x) => chip(x))}</div></section>` : ''}
</div>`,
    html`<span class="ui-mono ui-muted">${t.source}</span>`,
  );
}

function specCard(store: Store, c: CaseView): Html {
  const spec = caseSpec(store.root, c.id);
  if (!spec) {
    return card(
      'Playwright spec',
      empty('Not compiled yet', 'After the first passing run, kaas-qa compile writes a plain Playwright spec to qa/specs/. CI replays it with no model calls.'),
    );
  }
  return card(
    'Playwright spec',
    html`<div class="ui-card-body case-code-meta"><span class="ui-mono">${spec.path}</span>${spec.written ? chip('In the repo', 'pass') : chip('From the last passing run, not written yet', 'info')}</div>
<pre class="case-code" tabindex="0" aria-label="Playwright spec for ${c.id}"><code>${spec.code}</code></pre>`,
  );
}

export function casePage(store: Store, id: string, o: CasePageOptions = {}): Page | undefined {
  const c = caseView(store, id);
  if (!c.test && c.results.length === 0) return undefined;
  const messages = new Map<string, Record<string, string>>();
  const rows: Row[] = c.results.map(({ run, status, duration_ms }) => {
    const s = caseStatus(status);
    if (!messages.has(run.id)) messages.set(run.id, store.messages(run.id));
    const broke = status === 'failed' || status === 'error' ? (messages.get(run.id)?.[id] ?? '') : '';
    return {
      status: s.status || undefined,
      cells: [
        html`<a href="/runs/${encodeURIComponent(run.id)}">${run.id}</a>`,
        chip(s.label, s.status),
        { content: duration(duration_ms), num: true },
        { content: broke || '–', wrap: true },
        when(run.started_at),
        {
          content: store.evidence(run.id, id) ? html`<a href="/runs/${encodeURIComponent(run.id)}/cases/${encodeURIComponent(id)}">Evidence</a>` : html`<span class="ui-muted">None</span>`,
          actions: true,
        },
      ],
    };
  });
  const last = c.last ? caseStatus(c.last.status) : undefined;
  const notices: Html[] = [];
  if (o.saved && c.test) notices.push(attention('Test saved', `Saved to ${c.test.source}. Run it once to record its Playwright spec.`, 'pass'));
  if (o.runError) notices.push(attention('The run did not start', o.runError, 'fail'));
  if (c.active) notices.push(attention('Running now', `${c.active.run.id} started ${when(c.active.run.started_at)} UTC. Reload this page to see the result.`, 'wait', { label: 'Open run', href: `/runs/${encodeURIComponent(c.active.run.id)}`, size: 'sm' }));
  if (c.flaky)
    notices.push(
      attention(
        c.quarantined ? 'Quarantined as flaky' : 'This test looks flaky',
        c.quarantined
          ? 'It flipped between pass and fail, so its failures do not block a pull request until it is fixed.'
          : 'It both passed and failed in its last 10 runs. Check the failing runs for timing or test data problems.',
        'wait',
      ),
    );
  const sub = html`<span class="ui-mono">${id}</span>${c.feature ? html` · ${c.feature}` : ''}`;
  const passStatus: Status = !c.finished.length ? '' : c.passed === c.finished.length ? 'pass' : c.passed / c.finished.length < 0.8 ? 'fail' : 'wait';
  return {
    title: c.title,
    section: '/cases',
    styles: CASE_STYLES,
    crumbs: [{ label: 'Cases', href: '/cases' }, { label: c.title }],
    status: o.runError ? 400 : undefined,
    body: html`${pageHeader(c.title, sub, html`<div class="case-head-actions">${runForm(c, o)}</div>`)}
${notices}
<div class="case-stats">
${stat('Last result', last?.label ?? 'Never run', c.last ? `${when(c.last.run.started_at)} UTC` : undefined, last?.status || undefined)}
${stat('Pass rate', rate(c), c.finished.length ? `${c.passed} of ${c.finished.length} runs` : undefined, passStatus)}
${stat('Runs', String(c.finished.length))}
${stat('Average time', duration(c.avg_ms))}
${stat('Flaky', c.flaky ? 'Yes' : 'No', c.quarantined ? 'Quarantined' : undefined, c.flaky ? 'wait' : undefined)}
</div>
${card(
  'Recent results',
  html`<div class="ui-card-body case-recent">${strip(c.results.filter((r) => r.status !== 'queued' && r.status !== 'running'), 20, 'lg')}<div class="case-legend" aria-hidden="true"><span><span class="case-strip-cell" data-status="pass"></span>Passed</span><span><span class="case-strip-cell" data-status="fail"></span>Failed</span><span><span class="case-strip-cell"></span>No run</span></div></div>`,
  html`<span class="ui-muted">Oldest on the left</span>`,
)}
<div class="case-cols">
${testCard(store, c)}
${specCard(store, c)}
</div>
${table(
  'Run history',
  [{ label: 'Run' }, { label: 'Result' }, { label: 'Duration', wide: true, num: true }, { label: 'What broke' }, { label: 'Started (UTC)', wide: true }, { label: 'Evidence', actions: true }],
  rows,
  empty('Not run yet', 'Select Run now to run this test against your app.'),
)}`,
  };
}

const ISSUE_STATUS: Record<Issue['status'], { label: string; status: Status }> = {
  open: { label: 'Open', status: 'fail' },
  fixed: { label: 'Fixed', status: 'pass' },
  'wont-fix': { label: 'Won’t fix', status: '' },
};

export function issuesPage(store: Store, filter: string): Page {
  const all = store.issues();
  const keys = ['open', 'fixed', 'wont-fix', 'all'] as const;
  const key = (keys as readonly string[]).includes(filter) ? filter : 'open';
  const shown = all.filter((i) => key === 'all' || i.status === key).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const bar = tabs(
    'Filter issues',
    keys.map((k) => ({
      label: k === 'all' ? 'All' : ISSUE_STATUS[k].label,
      href: hrefWith('/issues', { status: k === 'open' ? undefined : k }),
      current: k === key,
      count: all.filter((i) => k === 'all' || i.status === k).length,
    })),
  );
  const rows: Row[] = shown.map((i) => {
    const s = ISSUE_STATUS[i.status] ?? { label: i.status, status: '' };
    return {
      status: s.status || undefined,
      cells: [
        html`<a href="/issues/${encodeURIComponent(i.id)}">${i.id}</a>`,
        { content: i.title, wrap: true },
        chip(s.label, s.status),
        i.test_id ? html`<a href="/cases/${encodeURIComponent(i.test_id)}">${i.test_id}</a>` : '–',
        i.run_id ? html`<a href="/runs/${encodeURIComponent(i.run_id)}">${i.run_id}</a>` : '–',
        when(i.created_at),
      ],
    };
  });
  return {
    title: 'Issues',
    section: '/issues',
    crumbs: [{ label: 'Issues' }],
    body: html`${pageHeader('Issues', 'A failed case opens an issue. A later pass marks it fixed.')}
${bar}
${table('Issues', [{ label: 'Issue' }, { label: 'Title', wide: true }, { label: 'Status' }, { label: 'Case', wide: true }, { label: 'Last run', wide: true }, { label: 'Opened (UTC)' }], rows, empty(key === 'open' ? 'No open issues' : 'No issues here', key === 'open' ? 'Every case passed on its latest run.' : 'Pick another filter.'))}`,
  };
}

export function issuePage(store: Store, id: string): Page | undefined {
  const i = store.issues().find((x) => x.id === id);
  if (!i) return undefined;
  const s = ISSUE_STATUS[i.status] ?? { label: i.status, status: '' };
  const evidence = i.run_id && i.test_id && store.evidence(i.run_id, i.test_id);
  const facts = html`<dl class="ui-card-body dash-facts">
<dt>Status</dt><dd>${chip(s.label, s.status)}</dd>
<dt>Case</dt><dd>${i.test_id ? html`<a href="/cases/${encodeURIComponent(i.test_id)}">${i.test_id}</a>` : '–'}</dd>
<dt>Last run</dt><dd>${i.run_id ? html`<a href="/runs/${encodeURIComponent(i.run_id)}">${i.run_id}</a>` : '–'}</dd>
<dt>Evidence</dt><dd>${evidence && i.run_id && i.test_id ? html`<a href="/runs/${encodeURIComponent(i.run_id)}/cases/${encodeURIComponent(i.test_id)}">Open evidence</a>` : 'None'}</dd>
<dt>Opened</dt><dd>${when(i.created_at)} UTC</dd>
</dl>`;
  const comments = i.comments.length
    ? html`<ul class="ui-card-body ui-stack" data-gap="sm">${i.comments.map((c) => html`<li>${c}</li>`)}</ul>`
    : html`<div class="ui-card-body ui-muted">No comments yet. Agents add them with the issues-update tool.</div>`;
  return {
    title: i.title,
    section: '/issues',
    crumbs: [{ label: 'Issues', href: '/issues' }, { label: i.id }],
    body: html`${pageHeader(i.title, i.id)}
<div class="dash-split">
${card('What broke', html`<p class="ui-card-body">${i.summary}</p>`)}
${card('Details', facts)}
</div>
${card('Comments', comments)}`,
  };
}
