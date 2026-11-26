/** The evidence viewer: steps on the left, the chosen step's screenshot, console and network on the right. */
import type { ConsoleEntry } from '../../contracts/index.ts';
import { attention, chip, empty, html, log, pageHeader, table, timeline, type LogLine, type Row, type Status } from '../html.ts';
import type { Store } from '../data.ts';
import { caseStatus, card, clock, duration, hrefWith, type Page } from '../layout.ts';

const LEVEL: Record<ConsoleEntry['level'], Status> = { error: 'fail', warn: 'wait', info: 'info', log: '', debug: '' };

/** A link that serves one file of this bundle. The server only serves paths the bundle names. */
export const fileHref = (runId: string, testId: string, path: string): string => hrefWith('/files', { run: runId, test: testId, path });

/** Hides the query string of a URL: it can carry tokens even after redaction marks it. */
function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search ? '?…' : ''}`;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

export function evidencePage(store: Store, runId: string, testId: string, stepParam: string): Page | undefined {
  const run = store.run(runId);
  const c = run?.cases.find((x) => x.test_id === testId);
  if (!run || !c) return undefined;
  const found = store.evidence(runId, testId);
  const crumbs = [
    { label: 'Runs', href: '/runs' },
    { label: run.id, href: `/runs/${encodeURIComponent(run.id)}` },
    { label: testId },
  ];
  const cs = caseStatus(c.status);
  const header = pageHeader(testId, html`${chip(cs.label, cs.status)} <span class="ui-muted">in run ${run.id}, ${duration(c.duration_ms)}</span>`);
  if (!found) {
    return {
      title: `Evidence for ${testId}`,
      section: '/runs',
      crumbs,
      body: html`${header}${empty('No evidence for this case', 'The run did not record a bundle for it. Evidence is written when the case runs in a browser.')}`,
    };
  }
  const { bundle } = found;
  const failedAt = c.status === 'failed' || c.status === 'error' ? bundle.steps.length - 1 : -1;
  const wanted = Number.parseInt(stepParam, 10);
  const index = Number.isInteger(wanted) && wanted >= 1 && wanted <= bundle.steps.length ? wanted - 1 : Math.max(failedAt, 0);
  const step = bundle.steps[index];
  const message = store.messages(run.id)[testId];

  const events = bundle.steps.map((s, i) => {
    const errors = s.console.filter((e) => e.level === 'error').length;
    const failed = i === failedAt;
    const status: Status = failed ? 'fail' : i < (failedAt === -1 ? bundle.steps.length : failedAt) ? 'pass' : '';
    const label = html`<a href="${hrefWith(`/runs/${encodeURIComponent(run.id)}/cases/${encodeURIComponent(testId)}`, { step: String(i + 1) })}"${i === index ? html` aria-current="step"` : ''}>${i + 1}. ${s.text}</a>`;
    return {
      time: clock(s.started_at),
      title: label,
      duration: duration(s.duration_ms),
      status,
      body: failed ? 'Failed here' : errors ? `${errors} console ${errors === 1 ? 'error' : 'errors'}` : undefined,
    };
  });

  const shot = step?.screenshot_path
    ? html`<figure class="dash-shot"><a href="${fileHref(run.id, testId, step.screenshot_path)}"><img src="${fileHref(run.id, testId, step.screenshot_path)}" alt="Screenshot after step ${index + 1}: ${step.text}" loading="lazy"></a>
<figcaption>After step ${index + 1}. Select to open full size.</figcaption></figure>`
    : empty('No screenshot for this step');

  const lines: LogLine[] = (step?.console ?? []).map((e) => ({ text: `${e.level.padEnd(5)} ${e.text}`, time: clock(e.ts), status: LEVEL[e.level] }));
  const net: Row[] = (step?.network ?? []).map((n) => {
    const st: Status = n.status === undefined ? '' : n.status >= 400 ? 'fail' : n.status >= 300 ? 'info' : 'pass';
    return {
      status: st === 'fail' ? 'fail' : undefined,
      cells: [
        n.method,
        { content: html`<span class="ui-mono">${shortUrl(n.url)}</span>`, wrap: true },
        n.status === undefined ? chip('No reply') : chip(String(n.status), st),
        { content: duration(n.duration_ms), num: true },
        n.redacted ? 'Scrubbed' : '–',
      ],
    };
  });

  const artefacts = [
    bundle.trace_path
      ? html`<li><a href="${fileHref(run.id, testId, bundle.trace_path)}" download>Download trace</a> <span class="ui-muted">Open it with <code>npx playwright show-trace</code> or trace.playwright.dev.</span></li>`
      : html`<li class="ui-muted">No trace was recorded.</li>`,
    bundle.video_path ? html`<li><a href="${fileHref(run.id, testId, bundle.video_path)}">Video</a></li>` : '',
  ];

  return {
    title: `Evidence for ${testId}`,
    section: '/runs',
    crumbs,
    body: html`${header}
${message && failedAt >= 0 ? attention('What broke', message, 'fail') : ''}
<div class="dash-split">
${card('Steps', html`<div class="ui-card-body">${timeline('Steps', events, 'No steps were recorded.')}</div>`)}
<div class="ui-stack">
${card(step ? `Step ${index + 1}: ${step.text}` : 'Step', html`<div class="ui-card-body">${shot}</div>`)}
${log('Console', lines, 'No console output in this step.')}
${table('Network', [{ label: 'Method' }, { label: 'Path' }, { label: 'Status' }, { label: 'Time', wide: true, num: true }, { label: 'Redaction', wide: true }], net, empty('No network requests in this step'), 'md')}
${card('Trace and video', html`<ul class="ui-card-body ui-stack" data-gap="sm">${artefacts}</ul>`)}
</div>
</div>`,
  };
}
