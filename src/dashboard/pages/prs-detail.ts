/** One pull request: its verdict, why, the flows it touched, how to reproduce a failure, and every run behind it. */
import { attention, chip, empty, html, pageHeader, table, type Html, type Row } from '../html.ts';
import { runOutcome, type Store } from '../data.ts';
import { card, caseStatus, duration, runDuration, short, when, type Page } from '../layout.ts';
import { evidencePageFor, flowResults, prViews, VERDICT, type Check, type PrView } from './prs-model.ts';
import { verdictChip } from './prs-list.ts';

function banner(p: PrView): Html {
  const c = p.current;
  const v = VERDICT[c.key];
  const body = c.key === 'fail' ? c.verdict.for_agent.summary || c.verdict.reasons[0]?.message || v.sentence : c.key === 'checking' ? `Run ${c.run?.id ?? ''} started ${when(c.run?.started_at)} UTC. This page shows the results so far.` : c.verdict.reasons[0]?.message || v.sentence;
  return attention(`${v.label}: ${v.sentence}`, body, v.status || 'info');
}

function flowsCard(c: Check, store: Store): Html {
  const rows: Row[] = flowResults(c, store.tests()).map((f) => ({
    status: f.status === 'fail' ? 'fail' : undefined,
    cells: [
      html`<span class="dash-strong">${f.flow}</span>`,
      chip(f.label, f.status),
      f.tests.length
        ? html`<ul class="dash-inline">${f.tests.map((t) => {
            const s = caseStatus(t.status);
            const link = c.run && c.run.cases.some((x) => x.test_id === t.id && x.evidence_ref) ? `/runs/${encodeURIComponent(c.run.id)}/cases/${encodeURIComponent(t.id)}` : `/cases/${encodeURIComponent(t.id)}`;
            return html`<li><a href="${link}">${t.id}</a> <span class="ui-muted">${s.label.toLowerCase()}</span></li>`;
          })}</ul>`
        : html`<span class="ui-muted">No test</span>`,
      { content: f.why, wrap: true },
    ],
  }));
  return card(
    'User flows touched',
    table(
      'User flows touched',
      [{ label: 'Flow' }, { label: 'Result' }, { label: 'Tests' }, { label: 'Why', wide: true }],
      rows,
      html`<div class="ui-card-body">${empty('No user flow touched', c.verdict.reasons[0]?.message ?? 'The diff reached no flow in the knowledge graph.')}</div>`,
    ),
  );
}

function reproCard(c: Check): Html | '' {
  const a = c.verdict.for_agent;
  if (c.verdict.verdict !== 'fail' || (a.repro_steps.length === 0 && !a.actual)) return '';
  const steps = a.repro_steps.map((s) => {
    const failed = s === a.failing_step;
    return html`<li${failed ? html` class="dash-step-failed" aria-current="step"` : ''}><span>${s}</span>${failed ? html` ${chip('Failed here', 'fail')}` : ''}</li>`;
  });
  const links = [...new Set([...(a.evidence_links ?? []), ...c.verdict.evidence_refs])]
    .map((r) => evidencePageFor(r))
    .filter((x): x is string => !!x);
  return card(
    'Reproduce the failure',
    html`${steps.length ? html`<ol class="ui-card-body dash-steps">${steps}</ol>` : ''}
<dl class="ui-card-body dash-outcome">
<div><dt>Expected</dt><dd>${a.expected || 'The flow completes.'}</dd></div>
<div data-status="fail"><dt>Actual</dt><dd>${a.actual || 'The test failed.'}</dd></div>
</dl>
<div class="ui-card-body ui-stack" data-gap="sm">
${a.repro_command ? html`<p>Run it locally:</p><pre class="dash-code" tabindex="0" aria-label="Command">${a.repro_command}</pre>` : ''}
${a.suspected_files?.length ? html`<p>Files to look at first:</p><ul class="dash-inline ui-mono">${a.suspected_files.map((f) => html`<li>${f}</li>`)}</ul>` : ''}
${links.length ? html`<p>${links.map((l, i) => html`${i ? ' · ' : ''}<a href="${l}">Open evidence${links.length > 1 ? ` ${i + 1}` : ''}</a>`)}</p>` : ''}
</div>`,
  );
}

function runsCard(p: PrView): Html {
  const rows: Row[] = p.checks.map((c, i) => {
    const o = c.run ? runOutcome(c.run) : undefined;
    const failed = c.run?.cases.filter((x) => x.status === 'failed' || x.status === 'error').length ?? 0;
    return {
      cells: [
        html`<span class="ui-mono">${short(c.verdict.pr.head_sha)}</span>${i === 0 ? html` <span class="ui-muted">latest</span>` : ''}`,
        verdictChip(c.key),
        c.run ? html`<a href="/runs/${encodeURIComponent(c.run.id)}">${c.run.id}</a>` : html`<span class="ui-muted">No run</span>`,
        o ? chip(o.label, o.status) : html`<span class="ui-muted">None</span>`,
        { content: c.run ? `${c.run.cases.length - failed} of ${c.run.cases.length}` : '–', num: true },
        { content: c.run ? duration(runDuration(c.run.started_at, c.run.ended_at)) : '–', num: true },
        c.run ? when(c.run.started_at) : '–',
      ],
    };
  });
  return card(
    'Runs behind the verdict',
    table(
      'Runs behind the verdict',
      [{ label: 'Head' }, { label: 'Verdict' }, { label: 'Run' }, { label: 'Run result', wide: true }, { label: 'Cases ok', wide: true, num: true }, { label: 'Took', wide: true, num: true }, { label: 'Started (UTC)', wide: true }],
      rows,
      html`<div class="ui-card-body">${empty('No runs', 'Nothing ran for this pull request.')}</div>`,
    ),
  );
}

function reasonsCard(c: Check): Html {
  const reasons = c.verdict.reasons;
  return card(
    'Why this verdict',
    reasons.length
      ? html`<ul class="ui-card-body ui-stack" data-gap="sm">${reasons.map((r) => html`<li><span class="dash-strong">${r.flow === '-' ? 'Whole change' : r.flow}</span>${r.test_id ? html` <span class="ui-muted">${r.test_id}</span>` : ''}<br>${r.message}</li>`)}</ul>`
      : html`<p class="ui-card-body ui-muted">No reasons were recorded.</p>`,
  );
}

export function prDetailPage(store: Store, numberParam: string, repo: string): Page | undefined {
  const n = Number.parseInt(numberParam, 10);
  if (!/^\d+$/.test(numberParam) || !Number.isInteger(n)) return undefined;
  const matches = prViews(store).filter((p) => p.number === n && (!repo || p.repo === repo));
  const p = matches[0];
  if (!p) return undefined;
  const c = p.current;
  const facts = html`<dl class="ui-card-body dash-facts">
<dt>Verdict</dt><dd>${verdictChip(c.key)}</dd>
<dt>Repository</dt><dd>${p.repo}</dd>
<dt>Head</dt><dd class="ui-mono">${short(c.verdict.pr.head_sha)}</dd>
<dt>Base</dt><dd class="ui-mono">${short(c.verdict.pr.base_sha)}</dd>
<dt>Latest run</dt><dd>${c.run ? html`<a href="/runs/${encodeURIComponent(c.run.id)}">${c.run.id}</a>` : 'None'}</dd>
<dt>Checked</dt><dd>${c.run ? `${when(c.run.started_at)} UTC` : '–'}</dd>
<dt>Preview</dt><dd>${c.run ? html`<span class="ui-mono">${c.run.target_url}</span>` : '–'}</dd>
</dl>`;
  return {
    title: `Pull request #${p.number}`,
    section: '/prs',
    crumbs: [{ label: 'Pull requests', href: '/prs' }, { label: `#${p.number}` }],
    body: html`${pageHeader(`Pull request #${p.number}`, html`<span class="dash-meta">${verdictChip(c.key)} ${p.repo} · head <span class="ui-mono">${short(c.verdict.pr.head_sha)}</span> · ${c.verdict.affected_flows.length} ${c.verdict.affected_flows.length === 1 ? 'flow' : 'flows'} touched</span>`)}
${banner(p)}
<div class="dash-detail">
<div class="ui-stack">
${flowsCard(c, store)}
${reproCard(c)}
${runsCard(p)}
</div>
<div class="ui-stack">
${card('Details', facts)}
${reasonsCard(c)}
</div>
</div>`,
  };
}
