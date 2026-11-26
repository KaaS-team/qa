/**
 * Evidence views: the console, network and trace panels for one step, the video player and its step
 * captions. The case result page in run-case.ts lays them out. Everything here reads evidence.v1 only.
 */
import type { ConsoleEntry, EvidenceV1 } from '../../contracts/index.ts';
import { button, chip, empty, html, log, table, type Html, type LogLine, type Row, type Status } from '../html.ts';
import { clock, duration, hrefWith } from '../layout.ts';
import { pathOf, type StepState } from './run-parts.ts';

export { evidencePage } from './run-case.ts';

const LEVEL: Record<ConsoleEntry['level'], Status> = { error: 'fail', warn: 'wait', info: 'info', log: '', debug: '' };

type Step = EvidenceV1['steps'][number];

/** A link that serves one file of this bundle. The server only serves paths the bundle names. */
export const fileHref = (runId: string, testId: string, path: string): string => hrefWith('/files', { run: runId, test: testId, path });

/** The console lines of one step, errors and warnings marked. */
export function consolePanel(step: Step | undefined): Html {
  const lines: LogLine[] = (step?.console ?? []).map((e) => ({ text: `${e.level.padEnd(5)} ${e.text}`, time: clock(e.ts), status: LEVEL[e.level] }));
  return log('Console', lines, 'No console output in this step.');
}

const httpStatus = (n: number | undefined): Status => (n === undefined ? 'fail' : n >= 400 ? 'fail' : n >= 300 ? 'info' : 'pass');

/** The requests one step made. Query strings stay hidden, and scrubbed requests say so. */
export function networkPanel(step: Step | undefined): Html {
  const rows: Row[] = (step?.network ?? []).map((n) => {
    const st = httpStatus(n.status);
    return {
      status: st === 'fail' ? 'fail' : undefined,
      cells: [
        n.method,
        { content: html`<span class="ui-mono">${pathOf(n.url)}</span>`, wrap: true },
        n.status === undefined ? chip('No reply', 'fail') : chip(String(n.status), st),
        { content: duration(n.duration_ms), num: true },
        n.redacted ? 'Scrubbed' : 'None',
      ],
    };
  });
  return table(
    'Network requests in this step',
    [{ label: 'Method' }, { label: 'Path' }, { label: 'Status' }, { label: 'Time', num: true }, { label: 'Redaction', wide: true }],
    rows,
    empty('No network requests in this step'),
    'md',
  );
}

/** The trace file and a timing table of every step, so a person can see where the time went. */
export function tracePanel(runId: string, bundle: EvidenceV1, states: StepState[], current: number): Html {
  const t0 = Date.parse(bundle.steps[0]?.started_at ?? '');
  const rows: Row[] = bundle.steps.map((s, i) => {
    const offset = Date.parse(s.started_at) - t0;
    const st = states[i] ?? { status: '' as Status, label: 'Not run' };
    return {
      status: st.status === 'fail' ? 'fail' : undefined,
      cells: [
        { content: String(i + 1), num: true },
        { content: i === current ? html`<strong>${s.text}</strong>` : s.text, wrap: true },
        chip(st.label, st.status),
        { content: Number.isFinite(offset) ? `+${duration(offset)}` : 'Unknown', num: true },
        { content: duration(s.duration_ms), num: true },
      ],
    };
  });
  const file = bundle.trace_path
    ? html`<div class="dash-trace-file">
<div>
<p class="dash-strong">Playwright trace</p>
<p class="ui-muted">Every action, DOM snapshot and request, frame by frame. Open it with <code class="ui-mono">npx playwright show-trace ${bundle.trace_path}</code> or at trace.playwright.dev.</p>
</div>
${button({ label: 'Download trace', href: fileHref(runId, bundle.test_id, bundle.trace_path), size: 'sm' })}
</div>`
    : empty('No trace was recorded', 'The timing below comes from the evidence bundle.');
  return html`${file}
${table(
  'Step timing',
  [{ label: 'Step', num: true }, { label: 'Action' }, { label: 'Result' }, { label: 'Started', num: true, wide: true }, { label: 'Took', num: true }],
  rows,
  empty('No steps were recorded'),
)}`;
}

/** The case recording, with a caption per step so the player says which step is on screen. */
export function videoPlayer(runId: string, bundle: EvidenceV1, captions: string): Html {
  if (!bundle.video_path) {
    return empty('No video for this case', 'The run did not record a video. Step screenshots are in the replay.');
  }
  const src = fileHref(runId, bundle.test_id, bundle.video_path);
  return html`<figure class="dash-video">
<video controls preload="metadata" src="${src}" aria-label="Recording of ${bundle.test_id}">
<track kind="captions" srclang="en" label="Steps" src="${captions}" default>
<a href="${src}">Download the recording</a>
</video>
<figcaption>The whole case as recorded. Captions name each step. <a href="${src}" download>Download</a></figcaption>
</figure>`;
}

const vttTime = (ms: number): string => {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3600000);
  const m = Math.floor((t % 3600000) / 60000);
  const s = Math.floor((t % 60000) / 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}.${p(t % 1000, 3)}`;
};

/** WebVTT captions, one cue per step, timed from the bundle. */
export function captionsVtt(bundle: EvidenceV1): string {
  const t0 = Date.parse(bundle.steps[0]?.started_at ?? '');
  const cues = bundle.steps.map((s, i) => {
    const start = Number.isFinite(t0) ? Date.parse(s.started_at) - t0 : 0;
    const from = Number.isFinite(start) ? start : 0;
    const text = `Step ${i + 1}: ${s.text}`.replace(/-->/g, '->').replace(/\r?\n/g, ' ');
    return `${i + 1}\n${vttTime(from)} --> ${vttTime(from + Math.max(s.duration_ms, 1))}\n${text}\n`;
  });
  return `WEBVTT\n\n${cues.join('\n')}`;
}
