/** Coverage: the share of changes tested, verdicts per pull request, coverage-gap todos, schedules and monitors. */
import { chip, empty, html, pageHeader, stat, table, type Row, type Status } from '../html.ts';
import { changesTested, runOutcome, type Store } from '../data.ts';
import { card, short, when, type Page } from '../layout.ts';

const VERDICT: Record<string, { label: string; status: Status }> = {
  pass: { label: 'Pass', status: 'pass' },
  fail: { label: 'Fail', status: 'fail' },
  unverified: { label: 'Unverified', status: 'wait' },
  skipped: { label: 'Skipped', status: '' },
};

export function coveragePage(store: Store): Page {
  const verdicts = store.verdicts();
  const ct = changesTested(verdicts);
  const risk = store.risk();
  const gaps = risk.filter((r) => r.tests === 0);

  const verdictRows: Row[] = verdicts.map((v) => {
    const s = VERDICT[v.verdict] ?? { label: v.verdict, status: '' };
    return {
      status: s.status || undefined,
      cells: [
        html`${v.pr.repo}<span class="ui-muted">#</span>${v.pr.number}`,
        html`<span class="ui-mono">${short(v.pr.head_sha)}</span>`,
        chip(s.label, s.status),
        { content: v.affected_flows.join(', ') || '–', wrap: true },
        { content: v.reasons[0]?.message ?? v.for_agent.summary, wrap: true },
        v.run_id ? html`<a href="/runs/${encodeURIComponent(v.run_id)}">${v.run_id}</a>` : '–',
      ],
    };
  });

  const todoRows: Row[] = risk.map((r) => ({
    status: r.tests === 0 ? 'wait' : undefined,
    cells: [
      { content: html`<span class="dash-todo">${r.tests === 0 ? 'Write a test' : 'Review the tests'}</span> for ${r.name}`, wrap: true },
      html`<span class="ui-mono">${r.feature}</span>`,
      { content: String(r.commits), num: true },
      { content: String(r.tests), num: true },
      { content: r.score.toFixed(2), num: true },
    ],
  }));

  return {
    title: 'Coverage',
    section: '/coverage',
    crumbs: [{ label: 'Coverage' }],
    body: html`${pageHeader('Coverage', 'Which changes got a real verdict, and which features need a test next.')}
<div class="ui-grid">
${stat('Changes tested', ct.percent === null ? '–' : `${ct.percent}%`, `${ct.tested} of ${ct.total} pull requests had a pass or fail verdict`, ct.percent === null ? undefined : ct.percent >= 80 ? 'pass' : 'wait')}
${stat('Unverified changes', String(ct.total - ct.tested), 'No test reached the changed flows', ct.total - ct.tested ? 'wait' : undefined)}
${stat('Coverage gaps', String(gaps.length), `${risk.length} features in the knowledge graph`, gaps.length ? 'wait' : 'pass')}
</div>
${card('Pull requests', table('Verdicts by pull request', [{ label: 'Pull request' }, { label: 'Head', wide: true }, { label: 'Verdict' }, { label: 'Flows reached', wide: true }, { label: 'Why' }, { label: 'Run', wide: true }], verdictRows, empty('No verdicts yet', 'Run kaas-qa pr on a pull request to get a diff-scoped verdict.')))}
${card('Coverage gap todos', table('Coverage gap todos, riskiest first', [{ label: 'Todo' }, { label: 'Feature', wide: true }, { label: 'Commits, 90 days', wide: true, num: true }, { label: 'Tests', wide: true, num: true }, { label: 'Risk', num: true }], todoRows, empty('No knowledge graph yet', 'Run kaas-qa explore to map the app. Gaps show up here.')))}`,
  };
}

export function schedulesPage(store: Store): Page {
  const schedules = store.schedules();
  const runs = store.runs().filter((r) => r.trigger === 'schedule');
  const rows: Row[] = schedules.map((s) => {
    const last = runs.find((r) => r.target_url === s.target_url);
    const o = last ? runOutcome(last) : undefined;
    return {
      status: !s.enabled ? undefined : o?.status,
      cells: [
        { content: s.name, wrap: true },
        chip(s.kind === 'monitor' ? 'Monitor' : 'Schedule', s.kind === 'monitor' ? 'info' : ''),
        html`<span class="ui-mono">${s.cron}</span>`,
        s.target_url,
        { content: String(s.tests.length), num: true },
        s.enabled ? chip('On', 'pass') : chip('Paused'),
        last && o ? html`<a href="/runs/${encodeURIComponent(last.id)}">${o.label}</a> <span class="ui-muted">${when(last.started_at)}</span>` : html`<span class="ui-muted">Not run yet</span>`,
      ],
    };
  });
  return {
    title: 'Schedules',
    section: '/schedules',
    crumbs: [{ label: 'Schedules' }],
    body: html`${pageHeader('Schedules and monitors', 'Runs on a timer. A monitor alerts on its first failure.')}
${table(
  'Schedules and monitors',
  [{ label: 'Name' }, { label: 'Kind', wide: true }, { label: 'Cron (UTC)', wide: true }, { label: 'Target', wide: true }, { label: 'Tests', wide: true, num: true }, { label: 'State' }, { label: 'Last run' }],
  rows,
  empty('No schedules yet', 'Add one to .kaas-qa/schedules.json with a name, a cron line, a target URL and the tests to run.'),
)}`,
  };
}
