/** The issue list: what is broken, how badly, and since when. Open and most severe first. */
import { chip, empty, html, pageHeader, stat, table, type Html, type Row } from '../html.ts';
import type { Store } from '../data.ts';
import { hrefWith, tabs, when, type Page } from '../layout.ts';
import { byPriority, ISSUE_STATE, issueViews, SEVERITIES, SEVERITY, type IssueView, type Severity } from './issues-model.ts';

const STATES = ['open', 'fixed', 'wont-fix', 'all'] as const;
type StateKey = (typeof STATES)[number];

export const severityChip = (s: Severity): Html => html`<span class="ui-chip dash-sev"${SEVERITY[s].status ? html` data-status="${SEVERITY[s].status}"` : ''}>${SEVERITY[s].label}</span>`;

function seenCell(v: IssueView): Html {
  if (!v.issue.test_id) return html`<span class="ui-muted">By hand</span>`;
  const n = v.seen.length;
  return html`${n} ${n === 1 ? 'run' : 'runs'}${v.checking && v.issue.status === 'open' ? html`<span class="dash-row-sub dash-checking" aria-busy="true">Checking now</span>` : ''}`;
}

function titleCell(v: IssueView): Html {
  return html`<a class="dash-row-title" href="/issues/${encodeURIComponent(v.issue.id)}">${v.issue.title}</a>
<span class="dash-row-sub">${v.issue.id}${v.repro.failedAt >= 0 ? html` · fails at step ${v.repro.failedAt + 1}` : ''}</span>`;
}

export function issuesListPage(store: Store, stateParam: string, severityParam: string): Page {
  const all = issueViews(store);
  const state: StateKey = (STATES as readonly string[]).includes(stateParam) ? (stateParam as StateKey) : 'open';
  const severity = (SEVERITIES as string[]).includes(severityParam) ? (severityParam as Severity) : undefined;
  const inState = all.filter((v) => state === 'all' || v.issue.status === state);
  const shown = inState.filter((v) => !severity || v.severity === severity).sort(byPriority);
  const open = all.filter((v) => v.issue.status === 'open');

  const stateTabs = tabs(
    'Filter issues by status',
    STATES.map((k) => ({
      label: k === 'all' ? 'All' : ISSUE_STATE[k].label,
      href: hrefWith('/issues', { status: k === 'open' ? undefined : k, severity }),
      current: k === state,
      count: all.filter((v) => k === 'all' || v.issue.status === k).length,
    })),
  );
  const sevLinks = html`<nav class="dash-filter" aria-label="Filter issues by severity"><span class="ui-muted" aria-hidden="true">Severity</span><ul>
${[undefined, ...SEVERITIES].map((s) => {
  const n = inState.filter((v) => !s || v.severity === s).length;
  const href = hrefWith('/issues', { status: state === 'open' ? undefined : state, severity: s });
  return html`<li><a href="${href}"${s === severity ? html` aria-current="true"` : ''}>${s ? SEVERITY[s].label : 'Any'} <span class="ui-num">${n}</span></a></li>`;
})}</ul></nav>`;

  const rows: Row[] = shown.map((v) => {
    const st = ISSUE_STATE[v.issue.status] ?? { label: v.issue.status, status: '' };
    return {
      status: v.issue.status === 'open' && v.severity === 'critical' ? 'fail' : undefined,
      cells: [
        severityChip(v.severity),
        { content: titleCell(v), wrap: true },
        v.flow || html`<span class="ui-muted">None</span>`,
        chip(st.label, st.status),
        seenCell(v),
        when(v.firstSeen),
        when(v.lastSeen),
      ],
    };
  });

  const critical = open.filter((v) => v.severity === 'critical').length;
  const flows = new Set(open.map((v) => v.flow).filter(Boolean));
  const fixed = all.filter((v) => v.issue.status === 'fixed').length;
  const stats = html`<div class="ui-grid">
${stat('Open', String(open.length), open.length ? `${flows.size} ${flows.size === 1 ? 'flow' : 'flows'} affected` : 'Nothing is broken', open.length ? 'fail' : 'pass')}
${stat('Critical', String(critical), critical ? 'Blocks paying or signing in' : 'None open', critical ? 'fail' : undefined)}
${stat('Fixed', String(fixed), fixed ? 'A later run passed' : 'None yet', fixed ? 'pass' : undefined)}
</div>`;

  const whenEmpty =
    all.length === 0
      ? empty('No open issues', 'Nothing has failed yet. When a case fails, an issue opens here with its repro steps and evidence.', { label: 'See runs', href: '/runs' })
      : state === 'open' && !severity
        ? empty('No open issues', 'Every case passed on its latest run.', { label: 'See fixed issues', href: '/issues?status=fixed' })
        : empty('No issues match', 'Try another status or severity.', { label: 'Clear filters', href: '/issues?status=all' });

  return {
    title: 'Issues',
    section: '/issues',
    crumbs: [{ label: 'Issues' }],
    body: html`${pageHeader('Issues', 'A failed case opens an issue with its repro steps and evidence. A later pass marks it fixed.')}
${all.length ? stats : ''}
${stateTabs}
${all.length ? sevLinks : ''}
${table(
  'Issues',
  [{ label: 'Severity' }, { label: 'Issue' }, { label: 'Flow', wide: true }, { label: 'Status' }, { label: 'Seen in', wide: true }, { label: 'First seen (UTC)', wide: true }, { label: 'Last seen (UTC)', wide: true }],
  rows,
  whenEmpty,
)}`,
  };
}
