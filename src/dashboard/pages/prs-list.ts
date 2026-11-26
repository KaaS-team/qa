/** The Pull requests page: each PR with its diff-scoped verdict, the flows it touched and the runs behind it. */
import { empty, html, pageHeader, stat, table, type Html, type Row } from '../html.ts';
import type { Store } from '../data.ts';
import { hrefWith, short, tabs, when, type Page } from '../layout.ts';
import { prHref, prViews, VERDICT, type PrView, type VerdictKey } from './prs-model.ts';

const FILTERS = ['all', 'fail', 'unverified', 'pass', 'checking'] as const;
type Filter = (typeof FILTERS)[number];

export function verdictChip(k: VerdictKey): Html {
  const v = VERDICT[k];
  return html`<span class="ui-chip dash-verdict"${v.status ? html` data-status="${v.status}"` : ''}${k === 'checking' ? html` aria-busy="true"` : ''}>${v.label}</span>`;
}

export const flowChips = (flows: string[]): Html =>
  flows.length ? html`<ul class="dash-flows" aria-label="Flows">${flows.map((f) => html`<li>${f}</li>`)}</ul>` : html`<span class="ui-muted">None</span>`;

function why(p: PrView): string {
  const c = p.current;
  if (c.key === 'checking') return VERDICT.checking.sentence;
  return c.verdict.reasons[0]?.message ?? VERDICT[c.key].sentence;
}

export function prsListPage(store: Store, filterParam: string): Page {
  const all = prViews(store);
  const filter: Filter = (FILTERS as readonly string[]).includes(filterParam) ? (filterParam as Filter) : 'all';
  const shown = all.filter((p) => filter === 'all' || p.current.key === filter);
  const repos = new Set(all.map((p) => p.repo));
  const many = repos.size > 1;
  const count = (k: VerdictKey) => all.filter((p) => p.current.key === k).length;

  const bar = tabs(
    'Filter pull requests by verdict',
    FILTERS.map((k) => ({
      label: k === 'all' ? 'All' : VERDICT[k].label,
      href: hrefWith('/prs', { verdict: k === 'all' ? undefined : k }),
      current: k === filter,
      count: k === 'all' ? all.length : count(k),
    })),
  );

  const rows: Row[] = shown.map((p) => {
    const c = p.current;
    const runs = p.checks.filter((x) => x.run).length;
    return {
      status: c.key === 'fail' ? 'fail' : undefined,
      cells: [
        html`<a class="dash-row-title" href="${prHref(p, many)}">#${p.number}</a><span class="dash-row-sub">${p.repo} · <span class="ui-mono">${short(c.verdict.pr.head_sha)}</span></span>`,
        verdictChip(c.key),
        flowChips(c.verdict.affected_flows),
        { content: why(p), wrap: true },
        c.run ? html`<a href="/runs/${encodeURIComponent(c.run.id)}">${c.run.id}</a>${runs > 1 ? html` <span class="ui-muted">+${runs - 1}</span>` : ''}` : html`<span class="ui-muted">No run</span>`,
        c.run ? when(c.run.started_at) : '–',
      ],
    };
  });

  const tested = all.filter((p) => p.current.key === 'pass' || p.current.key === 'fail').length;
  const stats = html`<div class="ui-grid">
${stat('Failing', String(count('fail')), count('fail') ? 'Fix before merging' : 'None', count('fail') ? 'fail' : undefined)}
${stat('Unverified', String(count('unverified')), count('unverified') ? 'Changed flows without a result' : 'None', count('unverified') ? 'wait' : undefined)}
${stat('Passing', String(count('pass')), count('pass') ? 'Clear to merge' : 'None', count('pass') ? 'pass' : undefined)}
${stat('Changes tested', all.length ? `${Math.round((tested / all.length) * 100)}%` : '–', `${tested} of ${all.length} pull requests have a pass or fail`)}
</div>`;

  const whenEmpty = all.length
    ? empty('No pull requests match', 'Pick another verdict.', { label: 'Show all', href: '/prs' })
    : empty('No pull requests yet', 'Run kaas-qa pr in CI. Each pull request then gets a verdict scoped to the flows its diff touches.');

  return {
    title: 'Pull requests',
    section: '/prs',
    crumbs: [{ label: 'Pull requests' }],
    body: html`${pageHeader('Pull requests', 'Each change is tested only on the user flows its diff touches.')}
${all.length ? stats : ''}
${bar}
${table(
  'Pull requests',
  [{ label: 'Pull request' }, { label: 'Verdict' }, { label: 'Flows touched', wide: true }, { label: 'Why', wide: true }, { label: 'Runs', wide: true }, { label: 'Checked (UTC)', wide: true }],
  rows,
  whenEmpty,
)}`,
  };
}
