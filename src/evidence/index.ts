/** Q2 evidence: collects screenshots, console, network, trace and video into evidence.v1. */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { validate } from '../contracts/index.ts';
import type { ConsoleEntry, EvidenceV1, NetworkEntry, StepEvidence } from '../contracts/index.ts';

/** Scrubs text before it is stored. Q8 plugs `src/redact` in here. */
export type Redactor = (text: string, kind: 'console' | 'url') => string;

export interface RecorderOptions {
  /** Bundle directory. Every path in index.json is relative to it. */
  dir: string;
  runId: string;
  testId: string;
  redact?: Redactor;
  now?: () => Date;
}

export interface RequestLike {
  method(): string;
  url(): string;
  response(): Promise<{ status(): number } | null>;
}

export interface PageLike {
  on(event: 'console', fn: (msg: { type(): string; text(): string }) => void): unknown;
  on(event: 'requestfinished' | 'requestfailed', fn: (req: RequestLike) => void): unknown;
}

/** Where the console messages and requests of a page go. */
export interface PageSink {
  console(level: string, text: string): void;
  network(method: string, url: string, status?: number, durationMs?: number): void;
}

/** Hooks console and network events of a Playwright page into a sink. A request that got no response has no status. */
export function attachPage(page: PageLike, sink: PageSink): void {
  page.on('console', (msg) => sink.console(msg.type() === 'warning' ? 'warn' : msg.type(), msg.text()));
  // A failed request can still have a response: Chromium reports an unread 404 body as failed.
  const request = (req: RequestLike) => {
    void req.response().then(
      (res) => sink.network(req.method(), req.url(), res?.status()),
      () => sink.network(req.method(), req.url()),
    );
  };
  page.on('requestfinished', request);
  page.on('requestfailed', request);
}

const LEVELS: ReadonlySet<string> = new Set(['log', 'info', 'warn', 'error', 'debug']);
const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

/** Writes one evidence bundle: index.json (evidence.v1), per-step files and a static viewer.html. */
export class EvidenceRecorder {
  private readonly steps: StepEvidence[] = [];
  private current: { step: StepEvidence; t0: number } | undefined;
  private trace: string | undefined;
  private video: string | undefined;
  private readonly now: () => Date;

  private readonly options: RecorderOptions;

  constructor(options: RecorderOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    mkdirSync(options.dir, { recursive: true });
  }

  startStep(text: string): void {
    this.endStep();
    const start = this.now();
    const step: StepEvidence = {
      index: this.steps.length,
      text,
      started_at: start.toISOString(),
      duration_ms: 0,
      console: [],
      network: [],
    };
    this.steps.push(step);
    this.current = { step, t0: start.getTime() };
  }

  /** Hooks console and network events of a Playwright page into the current step. */
  attach(page: PageLike): void {
    attachPage(page, this);
  }

  console(level: string, text: string): void {
    const step = this.need();
    const entry: ConsoleEntry = {
      level: (LEVELS.has(level) ? level : 'log') as ConsoleEntry['level'],
      text: this.scrub(text, 'console'),
      ts: this.now().toISOString(),
    };
    step.console.push(entry);
  }

  network(method: string, url: string, status?: number, durationMs?: number): void {
    const entry: NetworkEntry = { method, url: this.scrub(url, 'url'), redacted: this.options.redact !== undefined };
    if (status !== undefined) entry.status = status;
    if (durationMs !== undefined) entry.duration_ms = Math.max(0, Math.round(durationMs));
    this.need().network.push(entry);
  }

  /** Saves a screenshot and an optional DOM snapshot for the current step. */
  capture(screenshot: Uint8Array, dom?: string): void {
    const step = this.need();
    const base = `steps/${step.index}`;
    mkdirSync(join(this.options.dir, 'steps'), { recursive: true });
    writeFileSync(join(this.options.dir, `${base}.png`), screenshot);
    step.screenshot_path = `${base}.png`;
    if (dom !== undefined) {
      writeFileSync(join(this.options.dir, `${base}.html`), dom);
      step.dom_snapshot_ref = `${base}.html`;
    }
  }

  /** Copies a Playwright trace into the bundle. */
  setTrace(file: string): void {
    this.trace = this.copyIn(file);
  }

  /** Copies a Playwright video into the bundle. */
  setVideo(file: string): void {
    this.video = this.copyIn(file);
  }

  endStep(): void {
    if (!this.current) return;
    const { step, t0 } = this.current;
    step.duration_ms = Math.max(0, this.now().getTime() - t0);
    this.current = undefined;
  }

  /** Writes index.json and viewer.html and returns the validated bundle. */
  finish(): EvidenceV1 {
    this.endStep();
    const bundle: EvidenceV1 = {
      schema: 'evidence.v1',
      run_id: this.options.runId,
      test_id: this.options.testId,
      steps: this.steps,
    };
    if (this.trace) bundle.trace_path = this.trace;
    if (this.video) bundle.video_path = this.video;
    const errors = validate('evidence.v1', bundle);
    if (errors.length > 0) throw new Error(`Evidence bundle is not valid: ${errors.join('; ')}`);
    writeFileSync(join(this.options.dir, 'index.json'), `${JSON.stringify(bundle, null, 2)}\n`);
    writeFileSync(join(this.options.dir, 'viewer.html'), renderViewer(bundle));
    return bundle;
  }

  private scrub(text: string, kind: 'console' | 'url'): string {
    return this.options.redact ? this.options.redact(text, kind) : text;
  }

  private need(): StepEvidence {
    if (!this.current) throw new Error('Call startStep before recording evidence.');
    return this.current.step;
  }

  private copyIn(file: string): string {
    const name = slug(basename(file));
    copyFileSync(file, join(this.options.dir, name));
    return name;
  }
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A single static page. No server, no scripts, no network. Links are relative to the bundle. */
export function renderViewer(bundle: EvidenceV1): string {
  const steps = bundle.steps
    .map((s) => {
      const shot = s.screenshot_path
        ? `<a href="${esc(s.screenshot_path)}"><img src="${esc(s.screenshot_path)}" alt="Screenshot of step ${s.index + 1}"></a>`
        : '';
      const logs = s.console.length
        ? `<h4>Console</h4><ul>${s.console.map((c) => `<li class="${c.level}"><b>${c.level}</b> ${esc(c.text)}</li>`).join('')}</ul>`
        : '';
      const net = s.network.length
        ? `<h4>Network</h4><table>${s.network
            .map((n) => `<tr><td>${esc(n.method)}</td><td>${n.status ?? ''}</td><td>${esc(n.url)}</td></tr>`)
            .join('')}</table>`
        : '';
      const dom = s.dom_snapshot_ref ? `<p><a href="${esc(s.dom_snapshot_ref)}">DOM snapshot</a></p>` : '';
      return `<section><h3>Step ${s.index + 1}: ${esc(s.text)}</h3><p class="meta">${s.duration_ms} ms</p>${shot}${dom}${logs}${net}</section>`;
    })
    .join('\n');
  const links = [
    bundle.trace_path ? `<a href="${esc(bundle.trace_path)}">Playwright trace</a>` : '',
    bundle.video_path ? `<a href="${esc(bundle.video_path)}">Video</a>` : '',
    '<a href="index.json">index.json</a>',
  ]
    .filter(Boolean)
    .join(' | ');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Evidence: ${esc(bundle.test_id)}</title>
<style>body{font:15px system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}
section{border-top:1px solid #ccc;padding:1rem 0}img{max-width:100%;border:1px solid #ccc}.meta{color:#666}
li.error b{color:#b00020}li.warn b{color:#8a5a00}td{padding:0 .75rem 0 0;font-family:monospace}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}.meta{color:#aaa}}</style></head>
<body><h1>${esc(bundle.test_id)}</h1><p class="meta">Run ${esc(bundle.run_id)}</p><p>${links}</p>
${steps}
</body></html>
`;
}
