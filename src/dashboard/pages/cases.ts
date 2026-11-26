/** Cases (one per test) and issues. */
import type { Issue } from '../../mcp/jobs.ts';
import { chip, empty, html, pageHeader, table, type Row, type Status } from '../html.ts';
import { summarizeCases, type Store } from '../data.ts';
import { card, caseStatus, duration, hrefWith, percent, tabs, when, type Page } from '../layout.ts';

export function casesPage(store: Store): Page {
  const rows: Row[] = summarizeCases(store.tests(), store.runs(), (id) => store.quarantined(id)).map((c) => {
    const s = caseStatus(c.last_status);
    return {
      status: s.status || undefined,
      cells: [
        html`<a href="/cases/${encodeURIComponent(c.test_id)}">${c.test_id}</a>`,
        { content: c.title, wrap: true },
        c.flow || '–',
        html`${chip(s.label, s.status)}${c.flaky ? html` ${chip('Quarantined', 'wait')}` : ''}`,
        { content: percent(c.passed, c.runs), num: true },
        { content: String(c.runs), num: true },
        when(c.last_at),
      ],
    };
  });
  return {
    title: 'Cases',
    section: '/cases',
    crumbs: [{ label: 'Cases' }],
    body: html`${pageHeader('Cases', 'One row per test, with its latest result and pass rate.')}
${table(
  'Cases',
  [{ label: 'Case' }, { label: 'Title', wide: true }, { label: 'Flow', wide: true }, { label: 'Last result' }, { label: 'Pass rate', wide: true, num: true }, { label: 'Runs', wide: true, num: true }, { label: 'Last run (UTC)', wide: true }],
  rows,
  empty('No cases yet', 'Write a test in qa/ as a .qa.md file, then run it.'),
)}`,
  };
}

export function casePage(store: Store, id: string): Page | undefined {
  const test = store.tests().find((t) => t.id === id);
  const history = store.runs().flatMap((r) => r.cases.filter((c) => c.test_id === id).map((c) => ({ run: r, c })));
  if (!test && history.length === 0) return undefined;
  const messages = new Map<string, Record<string, string>>();
  const rows: Row[] = history.map(({ run, c }) => {
    const s = caseStatus(c.status);
    if (!messages.has(run.id)) messages.set(run.id, store.messages(run.id));
    const broke = c.status === 'failed' || c.status === 'error' ? (messages.get(run.id)?.[id] ?? '') : '';
    return {
      status: s.status || undefined,
      cells: [
        html`<a href="/runs/${encodeURIComponent(run.id)}">${run.id}</a>`,
        chip(s.label, s.status),
        { content: duration(c.duration_ms), num: true },
        { content: broke || '–', wrap: true },
        when(run.started_at),
        {
          content: store.evidence(run.id, id) ? html`<a href="/runs/${encodeURIComponent(run.id)}/cases/${encodeURIComponent(id)}">Evidence</a>` : html`<span class="ui-muted">None</span>`,
          actions: true,
        },
      ],
    };
  });
  const steps = test
    ? html`<ol class="ui-card-body dash-steps">${test.steps.map((s) => html`<li>${s.text}</li>`)}</ol>
${test.expectations.length ? html`<div class="ui-card-body dash-expect"><h3>Expect</h3><ul>${test.expectations.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}`
    : html`<div class="ui-card-body ui-muted">The test file is not in qa/ any more.</div>`;
  return {
    title: test?.title ?? id,
    section: '/cases',
    crumbs: [{ label: 'Cases', href: '/cases' }, { label: id }],
    body: html`${pageHeader(test?.title ?? id, test ? html`<span class="ui-mono">${test.source}</span> · flow ${test.flow}` : id)}
<div class="dash-split">
${card('Steps', steps)}
${table(
  'History',
  [{ label: 'Run' }, { label: 'Result' }, { label: 'Duration', wide: true, num: true }, { label: 'What broke' }, { label: 'Started (UTC)', wide: true }, { label: 'Evidence', actions: true }],
  rows,
  empty('Not run yet', 'This test has no runs. Run it with kaas-qa run.'),
)}
</div>`,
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
