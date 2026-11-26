/** Runs list, one run, and the overview. */
import type { RunV1 } from '../../contracts/index.ts';
import { attention, button, chip, empty, html, pageHeader, stat, table, type Row } from '../html.ts';
import { changesTested, runOutcome, summarizeRun, type Store } from '../data.ts';
import { caseStatus, card, duration, hrefWith, percent, runDuration, short, tabs, when, type Page } from '../layout.ts';
import { actualFrom, brokePanel, caseHref, isFailure, issueFor, stepStrip, TRIGGER, type RunCase } from './run-parts.ts';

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
  const tests = new Map(store.tests().map((t) => [t.id, t]));
  const bundles = new Map(run.cases.map((c) => {
    let b;
    try {
      b = store.evidence(run.id, c.test_id)?.bundle;
    } catch {
      b = undefined;
    }
    return [c.test_id, b] as const;
  }));
  // Failures first, then what is still going, then the rest in run order.
  const rank = (c: RunCase) => (isFailure(c.status) ? 0 : c.status === 'running' ? 1 : c.status === 'queued' ? 2 : 3);
  const ordered = run.cases.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
  const rows: Row[] = ordered.map((c) => {
    const cs = caseStatus(c.status);
    const t = tests.get(c.test_id);
    const bundle = bundles.get(c.test_id);
    const broke = isFailure(c.status) ? actualFrom(messages[c.test_id]) ?? 'No detail was recorded.' : '';
    return {
      status: cs.status === 'fail' ? 'fail' : undefined,
      cells: [
        { content: html`<a href="${caseHref(run.id, c.test_id)}">${t?.title ?? c.test_id}</a><span class="dash-sub ui-mono">${c.test_id}</span>`, wrap: true },
        chip(cs.label, cs.status),
        stepStrip(c, bundle?.steps, t?.steps.length),
        { content: broke || html`<span class="ui-muted">${c.status === 'running' || c.status === 'queued' ? 'Not finished' : 'Nothing'}</span>`, wrap: true },
        { content: c.duration_ms === undefined ? html`<span class="ui-muted">Not yet</span>` : duration(c.duration_ms), num: true },
        c.cache_hit === undefined ? 'Not yet' : c.cache_hit ? 'Cached' : 'Live',
        {
          content: bundle
            ? html`<a href="${caseHref(run.id, c.test_id)}">Replay<span class="ui-visually-hidden"> ${c.test_id}</span></a>`
            : html`<span class="ui-muted">None</span>`,
          actions: true,
        },
      ],
    };
  });
  const failing = ordered.filter((c) => isFailure(c.status));
  const finished = run.cases.filter((c) => c.status !== 'queued' && c.status !== 'running').length;
  const top = o.status === 'wait'
    ? attention('This run is still going', `${finished} of ${s.total} cases have finished. Reload the page to see the latest.`, 'wait')
    : '';
  const broke = failing.length
    ? html`<section class="ui-section dash-run-broke" aria-labelledby="run-broke-h">
<h2 id="run-broke-h">What broke <span class="ui-muted ui-num">${failing.length} of ${s.total}</span></h2>
${failing.map((c) =>
  brokePanel({ run, c, test: tests.get(c.test_id), steps: bundles.get(c.test_id)?.steps ?? [], message: messages[c.test_id], issue: issueFor(store, run.id, c.test_id), named: true, replay: !!bundles.get(c.test_id) }),
)}
</section>`
    : '';
  const totalSteps = [...bundles.values()].reduce((n, b) => n + (b?.steps.length ?? 0), 0);
  return {
    title: `Run ${run.id}`,
    section: '/runs',
    crumbs: [{ label: 'Runs', href: '/runs' }, { label: run.id }],
    body: html`${pageHeader(run.id, html`${chip(o.label, o.status)} <span class="ui-muted">${TRIGGER[run.trigger] ?? run.trigger} on <span class="ui-mono">${run.target_url}</span>, commit <span class="ui-mono">${short(run.commit)}</span>, started ${when(run.started_at)} UTC</span>`)}
${top}
<div class="ui-grid">
${stat('Passed', `${s.passed} of ${s.total}`, s.total ? percent(s.passed, s.total) : 'No cases', s.total > 0 && s.passed === s.total ? 'pass' : undefined)}
${stat('Failed', String(s.failed), s.failed ? 'See what broke below' : 'Nothing broke', s.failed ? 'fail' : undefined)}
${stat('Steps recorded', String(totalSteps), `Across ${s.total} ${s.total === 1 ? 'case' : 'cases'}`)}
${stat('Duration', o.status === 'wait' ? 'Running' : duration(runDuration(run.started_at, run.ended_at)), `Cache ${run.cache_mode}`, o.status === 'wait' ? 'wait' : undefined)}
</div>
${broke}
${card(
  'Cases',
  table(
    'Cases in this run',
    [{ label: 'Case' }, { label: 'Result' }, { label: 'Steps', wide: true }, { label: 'What broke', wide: true }, { label: 'Duration', wide: true, num: true }, { label: 'Cache', wide: true }, { label: 'Replay', actions: true }],
    rows,
    empty('This run has no cases', 'The run started with an empty test list.'),
  ),
  html`<span class="ui-muted ui-num">${s.total}</span>`,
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
    cells: [html`<a href="/issues/${encodeURIComponent(i.id)}">${i.title}</a>`, i.test_id ?? 'None', when(i.created_at)],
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
${stat('Changes tested', ct.percent === null ? 'None yet' : `${ct.percent}%`, `${ct.tested} of ${ct.total} pull requests`, ct.percent === null ? undefined : ct.percent >= 80 ? 'pass' : 'wait')}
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
