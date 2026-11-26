/** Coverage: the share of changes tested, verdicts per pull request and coverage-gap todos. Schedules live in schedules-page.ts. */
import { chip, empty, html, pageHeader, stat, table, type Row, type Status } from '../html.ts';
import { changesTested, type Store } from '../data.ts';
import { card, short, type Page } from '../layout.ts';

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
    body: html`${pageHeader('Coverage', 'Which changes got a real verdict, and which features need a test next.', gaps.length || risk.length ? html`<a class="ui-button" href="/map?show=gaps">See gaps on the app map</a>` : undefined)}
<div class="ui-grid">
${stat('Changes tested', ct.percent === null ? '–' : `${ct.percent}%`, `${ct.tested} of ${ct.total} pull requests had a pass or fail verdict`, ct.percent === null ? undefined : ct.percent >= 80 ? 'pass' : 'wait')}
${stat('Unverified changes', String(ct.total - ct.tested), 'No test reached the changed flows', ct.total - ct.tested ? 'wait' : undefined)}
${stat('Coverage gaps', String(gaps.length), `${risk.length} features in the knowledge graph`, gaps.length ? 'wait' : 'pass')}
</div>
${card('Pull requests', table('Verdicts by pull request', [{ label: 'Pull request' }, { label: 'Head', wide: true }, { label: 'Verdict' }, { label: 'Flows reached', wide: true }, { label: 'Why' }, { label: 'Run', wide: true }], verdictRows, empty('No verdicts yet', 'Run kaas-qa pr on a pull request to get a diff-scoped verdict.')))}
${card('Coverage gap todos', table('Coverage gap todos, riskiest first', [{ label: 'Todo' }, { label: 'Feature', wide: true }, { label: 'Commits, 90 days', wide: true, num: true }, { label: 'Tests', wide: true, num: true }, { label: 'Risk', num: true }], todoRows, empty('No knowledge graph yet', 'Run kaas-qa explore to map the app. Gaps show up here.')))}`,
  };
}
