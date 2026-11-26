/** One issue: plain-English repro steps, the failing evidence, severity, first and last seen, and filing. */
import { attention, button, chip, empty, html, log, pageHeader, table, timeline, type Html, type LogLine, type Row, type Status } from '../html.ts';
import type { Store } from '../data.ts';
import { card, caseStatus, clock, hrefWith, when, type Page } from '../layout.ts';
import { fileHref } from './evidence.ts';
import { ISSUE_STATE, issueView, SEVERITY, ticketFor, type IssueView } from './issues-model.ts';
import { severityChip } from './issues-list.ts';

const runLink = (id: string) => html`<a href="/runs/${encodeURIComponent(id)}">${id}</a>`;

/** Hides the query string: it can carry tokens even after redaction marks it. */
export function pathOnly(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search ? '?…' : ''}`;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

function reproCard(v: IssueView): Html {
  const r = v.repro;
  if (r.steps.length === 0) {
    return card('Steps to reproduce', html`<div class="ui-card-body">${empty('No steps recorded', 'This issue was recorded by hand. Write a test for it in qa/ so a run can reproduce it.')}</div>`);
  }
  const steps = r.steps.map((s, i) => {
    const failed = i === r.failedAt;
    const after = r.failedAt >= 0 && i > r.failedAt;
    return html`<li${failed ? html` class="dash-step-failed" aria-current="step"` : after ? html` class="ui-muted"` : ''}><span>${s}</span>${failed ? html` ${chip('Failed here', 'fail')}` : after ? html` <span class="ui-visually-hidden">(not reached)</span>` : ''}</li>`;
  });
  const outcome = html`<dl class="ui-card-body dash-outcome">
<div><dt>Expected</dt><dd>${r.expected.length ? (r.expected.length === 1 ? r.expected[0] : html`<ul>${r.expected.map((e) => html`<li>${e}</li>`)}</ul>`) : 'The flow completes.'}</dd></div>
<div data-status="fail"><dt>Actual</dt><dd>${r.actual}</dd></div>
</dl>`;
  const source = v.test ? html`<span class="ui-muted ui-mono dash-card-meta">${v.test.source}</span>` : undefined;
  return card('Steps to reproduce', html`<ol class="ui-card-body dash-steps">${steps}</ol>
${outcome}`, source);
}

function evidenceCard(v: IssueView): Html {
  const runId = v.issue.run_id ?? v.seen[v.seen.length - 1]?.run.id;
  const testId = v.issue.test_id;
  const ev = v.evidence;
  if (!ev || !runId || !testId) {
    return card('Failing evidence', html`<div class="ui-card-body">${empty('No evidence for this issue', testId ? 'The run did not record a bundle for this case. Evidence is written when the case runs in a browser.' : 'Issues recorded by hand have no run behind them.')}</div>`);
  }
  const at = v.repro.failedAt >= 0 && v.repro.failedAt < ev.steps.length ? v.repro.failedAt : ev.steps.length - 1;
  const step = ev.steps[at];
  const shot = step?.screenshot_path
    ? html`<figure class="dash-shot"><a href="${fileHref(runId, testId, step.screenshot_path)}"><img src="${fileHref(runId, testId, step.screenshot_path)}" alt="Screenshot after step ${at + 1}: ${step.text}" loading="lazy"></a>
<figcaption>After step ${at + 1}, ${step.text}. Select to open full size.</figcaption></figure>`
    : empty('No screenshot for this step');
  const lines: LogLine[] = (step?.console ?? [])
    .filter((c) => c.level === 'error' || c.level === 'warn')
    .map((c) => ({ text: `${c.level.padEnd(5)} ${c.text}`, time: clock(c.ts), status: (c.level === 'error' ? 'fail' : 'wait') as Status }));
  const bad: Row[] = (step?.network ?? [])
    .filter((n) => (n.status ?? 0) >= 400 || n.status === undefined)
    .map((n) => ({
      status: 'fail',
      cells: [n.method, { content: html`<span class="ui-mono">${pathOnly(n.url)}</span>`, wrap: true }, n.status === undefined ? chip('No reply') : chip(String(n.status), 'fail')],
    }));
  const open = hrefWith(`/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(testId)}`, { step: String(at + 1) });
  return card(
    'Failing evidence',
    html`<div class="ui-card-body ui-stack">
${shot}
${log('Console errors', lines, 'No console errors in this step.')}
${table('Failed requests', [{ label: 'Method' }, { label: 'Path' }, { label: 'Status' }], bad, html`<p class="ui-muted dash-note">No failed requests in this step.</p>`)}
</div>`,
    html`<a class="ui-button" data-size="sm" data-variant="ghost" href="${open}">Open full evidence</a>`,
  );
}

function detailsCard(v: IssueView, fp: string): Html {
  const st = ISSUE_STATE[v.issue.status] ?? { label: v.issue.status, status: '' };
  const n = v.seen.length;
  return card(
    'Details',
    html`<dl class="ui-card-body dash-facts">
<dt>Severity</dt><dd>${severityChip(v.severity)}<span class="dash-why">${v.severityWhy}</span></dd>
<dt>Status</dt><dd>${chip(st.label, st.status)}</dd>
<dt>Flow</dt><dd>${v.flow || 'None'}</dd>
<dt>Case</dt><dd>${v.issue.test_id ? html`<a href="/cases/${encodeURIComponent(v.issue.test_id)}">${v.issue.test_id}</a>` : 'None'}</dd>
<dt>First seen</dt><dd>${when(v.firstSeen)} UTC${v.seen[0] ? html` in ${runLink(v.seen[0].run.id)}` : ''}</dd>
<dt>Last seen</dt><dd>${when(v.lastSeen)} UTC${v.seen[n - 1] ? html` in ${runLink(v.seen[n - 1]!.run.id)}` : ''}</dd>
<dt>Seen in</dt><dd>${v.issue.test_id ? `${n} ${n === 1 ? 'run' : 'runs'}` : 'Recorded by hand'}</dd>
${v.fixedIn ? html`<dt>Fixed in</dt><dd>${runLink(v.fixedIn.id)}, ${when(v.fixedIn.started_at)} UTC</dd>` : ''}
<dt>Fingerprint</dt><dd class="ui-mono">${fp}</dd>
</dl>`,
  );
}

function historyCard(store: Store, v: IssueView): Html | '' {
  const id = v.issue.test_id;
  if (!id) return '';
  const events = store
    .runs()
    .map((run) => ({ run, c: run.cases.find((c) => c.test_id === id) }))
    .filter((h) => h.c)
    .sort((a, b) => a.run.started_at.localeCompare(b.run.started_at))
    .map(({ run, c }) => {
      const s = caseStatus(c!.status);
      return { time: when(run.started_at), title: html`${runLink(run.id)} ${chip(s.label, s.status)}`, status: s.status || undefined };
    });
  return card('Case history', html`<div class="ui-card-body">${timeline('Case history, oldest first', events, 'This case has not run yet.')}</div>`);
}

function banner(v: IssueView): Html {
  const notes: Html[] = [];
  if (v.issue.status === 'fixed') notes.push(attention('Fixed', v.fixedIn ? `The case passed in ${v.fixedIn.id} on ${when(v.fixedIn.started_at)} UTC.` : 'Marked fixed.', 'pass'));
  else if (v.issue.status === 'open' && (v.severity === 'critical' || v.severity === 'high')) notes.push(attention(`${SEVERITY[v.severity].label}: ${v.severityWhy}`, v.repro.actual, v.severity === 'critical' ? 'fail' : 'wait'));
  if (v.checking) notes.push(attention('Checking now', 'A run is testing this case right now. This page shows the last finished result.', 'info'));
  return html`${notes}`;
}

export function issueDetailPage(store: Store, id: string): Page | undefined {
  const issue = store.issues().find((x) => x.id === id);
  if (!issue) return undefined;
  const v = issueView(store, issue);
  const t = ticketFor(v);
  const st = ISSUE_STATE[issue.status] ?? { label: issue.status, status: '' };
  const fileHrefFor = (to: string) => `/issues/${encodeURIComponent(issue.id)}/file?to=${to}`;
  const actions = html`${button({ label: 'File to Jira', href: fileHrefFor('jira'), variant: 'primary' })}${button({ label: 'File to Linear', href: fileHrefFor('linear') })}`;
  const comments = issue.comments.length
    ? html`<ul class="ui-card-body ui-stack" data-gap="sm">${issue.comments.map((c) => html`<li>${c}</li>`)}</ul>`
    : html`<p class="ui-card-body ui-muted">No comments yet. Agents add them with the issues-update tool.</p>`;
  return {
    title: issue.title,
    section: '/issues',
    crumbs: [{ label: 'Issues', href: '/issues' }, { label: issue.id }],
    body: html`${pageHeader(issue.title, html`<span class="dash-meta">${severityChip(v.severity)} ${chip(st.label, st.status)} <span class="ui-mono">${issue.id}</span>${v.flow ? html` · ${v.flow} flow` : ''} · last seen ${when(v.lastSeen)} UTC</span>`, actions)}
${banner(v)}
<div class="dash-detail">
<div class="ui-stack">
${reproCard(v)}
${evidenceCard(v)}
</div>
<div class="ui-stack">
${detailsCard(v, t.fingerprint)}
${historyCard(store, v)}
${card('Comments', comments)}
</div>
</div>`,
  };
}
