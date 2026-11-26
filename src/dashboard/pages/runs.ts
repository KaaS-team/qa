/** Runs list, one run, and the overview. */
import type { RunV1 } from '../../contracts/index.ts';
import { attention, button, chip, empty, html, pageHeader, stat, table, type Row } from '../html.ts';
import { changesTested, runOutcome, summarizeRun, type Store } from '../data.ts';
import { caseStatus, card, duration, hrefWith, percent, runDuration, short, tabs, when, type Page } from '../layout.ts';

const runLink = (r: RunV1) => html`<a href="/runs/${encodeURIComponent(r.id)}">${r.id}</a>`;

function runRow(r: RunV1): Row {
  const s = summarizeRun(r);
  const o = runOutcome(r);
  return {
    status: o.status,
    cells: [
      runLink(r),
      chip(o.label, o.status),
      r.trigger,
      html`<span class="ui-mono">${short(r.commit)}</span>`,
      { content: `${s.passed}/${s.total}`, num: true },
      { content: duration(runDuration(r.started_at, r.ended_at)), num: true },
      when(r.started_at),
    ],
  };
}

const RUN_COLUMNS = [
  { label: 'Run' },
  { label: 'Status' },
  { label: 'Trigger', wide: true },
  { label: 'Commit', wide: true },
  { label: 'Passed', num: true },
  { label: 'Duration', wide: true, num: true },
  { label: 'Started (UTC)' },
];

const noRuns = empty('No runs yet', 'Start one with kaas-qa run qa/, or from an agent with the runs-start tool.');

export function runsPage(store: Store, filter: string): Page {
  const runs = store.runs();
  const groups: Record<string, (r: RunV1) => boolean> = {
    all: () => true,
    failed: (r) => runOutcome(r).status === 'fail',
    passed: (r) => runOutcome(r).status === 'pass',
    running: (r) => runOutcome(r).status === 'wait',
  };
  const key = filter in groups ? filter : 'all';
  const shown = runs.filter(groups[key] ?? (() => true));
  const bar = tabs(
    'Filter runs',
    Object.keys(groups).map((k) => ({
      label: k[0]?.toUpperCase() + k.slice(1),
      href: hrefWith('/runs', { status: k === 'all' ? undefined : k }),
      current: k === key,
      count: runs.filter(groups[k] ?? (() => true)).length,
    })),
  );
  const filtered = runs.length ? empty('No runs match', 'Pick another filter.', { label: 'Show all runs', href: '/runs' }) : noRuns;
  return {
    title: 'Runs',
    section: '/runs',
    crumbs: [{ label: 'Runs' }],
    body: html`${pageHeader('Runs', 'Every run of your tests, newest first.')}
${bar}
${table('Runs', RUN_COLUMNS, shown.map(runRow), filtered)}`,
  };
}

export function runPage(store: Store, id: string): Page | undefined {
  const run = store.run(id);
  if (!run) return undefined;
  const s = summarizeRun(run);
  const o = runOutcome(run);
  const messages = store.messages(run.id);
  const rows: Row[] = run.cases.map((c) => {
    const cs = caseStatus(c.status);
    const broke = c.status === 'failed' || c.status === 'error' ? (messages[c.test_id] ?? 'No detail was recorded.') : '';
    const hasEvidence = store.evidence(run.id, c.test_id) !== undefined;
    return {
      status: cs.status || undefined,
      cells: [
        html`<a href="/cases/${encodeURIComponent(c.test_id)}">${c.test_id}</a>`,
        chip(cs.label, cs.status),
        { content: duration(c.duration_ms), num: true },
        c.cache_hit === undefined ? '–' : c.cache_hit ? 'Replay' : 'Live',
        { content: broke || html`<span class="ui-muted">–</span>`, wrap: true },
        {
          content: hasEvidence
            ? html`<a href="/runs/${encodeURIComponent(run.id)}/cases/${encodeURIComponent(c.test_id)}">Evidence</a>`
            : html`<span class="ui-muted">None</span>`,
          actions: true,
        },
      ],
    };
  });
  const failing = run.cases.find((c) => c.status === 'failed' || c.status === 'error');
  const alert = failing
    ? attention(
        `${s.failed} of ${s.total} cases failed`,
        messages[failing.test_id] ?? `${failing.test_id} ended as ${failing.status}.`,
        'fail',
        store.evidence(run.id, failing.test_id)
          ? { label: 'Open evidence', href: `/runs/${encodeURIComponent(run.id)}/cases/${encodeURIComponent(failing.test_id)}` }
          : undefined,
      )
    : '';
  return {
    title: `Run ${run.id}`,
    section: '/runs',
    crumbs: [{ label: 'Runs', href: '/runs' }, { label: run.id }],
    body: html`${pageHeader(run.id, html`${chip(o.label, o.status)} <span class="ui-muted">${run.trigger} run on ${run.target_url}, commit <span class="ui-mono">${short(run.commit)}</span>, cache ${run.cache_mode}</span>`)}
${alert}
<div class="ui-grid">
${stat('Cases', String(s.total))}
${stat('Passed', String(s.passed), percent(s.passed, s.total), s.passed === s.total && s.total > 0 ? 'pass' : undefined)}
${stat('Failed', String(s.failed), undefined, s.failed ? 'fail' : undefined)}
${stat('Duration', duration(runDuration(run.started_at, run.ended_at)), `Started ${when(run.started_at)} UTC`)}
</div>
${table(
  'Cases in this run',
  [{ label: 'Case' }, { label: 'Status' }, { label: 'Duration', wide: true, num: true }, { label: 'Cache', wide: true }, { label: 'What broke' }, { label: 'Evidence', actions: true }],
  rows,
  empty('This run has no cases', 'The run started with an empty test list.'),
)}`,
  };
}

export function overviewPage(store: Store): Page {
  const runs = store.runs();
  const latest = runs[0];
  const issues = store.issues().filter((i) => i.status === 'open');
  const ct = changesTested(store.verdicts());
  const gaps = store.risk().filter((r) => r.tests === 0);
  const finished = runs.filter((r) => r.ended_at).slice(0, 20);
  const cases = finished.flatMap((r) => r.cases.filter((c) => c.status !== 'skipped'));
  const passed = cases.filter((c) => c.status === 'passed').length;

  let banner = html``;
  if (latest && runOutcome(latest).status === 'fail') {
    const s = summarizeRun(latest);
    banner = attention(`The latest run failed`, `${s.failed} of ${s.total} cases failed in ${latest.id}.`, 'fail', {
      label: 'Open run',
      href: `/runs/${encodeURIComponent(latest.id)}`,
    });
  }

  const issueRows: Row[] = issues.slice(0, 5).map((i) => ({
    status: 'fail',
    cells: [html`<a href="/issues/${encodeURIComponent(i.id)}">${i.title}</a>`, i.test_id ?? '–', when(i.created_at)],
  }));

  return {
    title: 'Overview',
    section: '/',
    crumbs: [{ label: 'Overview' }],
    body: html`${pageHeader('Overview', 'How your tests are doing across recent runs and changes.', button({ label: 'All runs', href: '/runs', variant: 'secondary', size: 'sm' }))}
${banner}
<div class="ui-grid">
${stat('Pass rate, last 20 runs', percent(passed, cases.length), `${passed} of ${cases.length} cases`, cases.length ? (passed === cases.length ? 'pass' : 'wait') : undefined)}
${stat('Open issues', String(issues.length), issues.length ? 'Needs a look' : 'All clear', issues.length ? 'fail' : 'pass')}
${stat('Changes tested', ct.percent === null ? '–' : `${ct.percent}%`, `${ct.tested} of ${ct.total} pull requests`, ct.percent === null ? undefined : ct.percent >= 80 ? 'pass' : 'wait')}
${stat('Coverage gaps', String(gaps.length), gaps.length ? 'Features with no test' : 'Every feature has a test', gaps.length ? 'wait' : 'pass')}
</div>
<div class="ui-grid" data-cols="2">
${card('Recent runs', table('Recent runs', RUN_COLUMNS.slice(0, 2).concat([{ label: 'Passed', num: true }, { label: 'Started (UTC)' }]), runs.slice(0, 6).map((r) => {
  const row = runRow(r);
  return { status: row.status, cells: [row.cells[0], row.cells[1], row.cells[4], row.cells[6]] };
}), noRuns), html`<a href="/runs">View all</a>`)}
${card('Open issues', table('Open issues', [{ label: 'Issue' }, { label: 'Case', wide: true }, { label: 'Opened (UTC)' }], issueRows, empty('No open issues', 'A failed case opens one. A later pass marks it fixed.')), html`<a href="/issues">View all</a>`)}
</div>`,
  };
}
