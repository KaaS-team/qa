/**
 * Masking and per-step evidence for the run loop. Nothing reaches disk or the model before it is masked:
 * evidence is held in memory while a case runs and written once at the end, when every masked value is known.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EvidenceRecorder, type PageSink } from '../evidence/index.ts';
import { redactText, writeEvidenceFile, type RedactRules } from '../redact/index.ts';
import type { Driver, Recording, StepObserver } from './types.ts';

/** Shorter masked values are not scrubbed by exact match: replacing every "ok" would wreck the evidence. */
export const MIN_MASKED_LENGTH = 3;

/** Scrubs text with the redact rules and with every masked field value seen so far. */
export class Masker {
  readonly rules: RedactRules;
  private readonly values = new Set<string>();

  constructor(rules: RedactRules) {
    this.rules = rules;
  }

  add(values: string[]): void {
    for (const v of values) {
      const t = v.trim();
      if (t.length >= MIN_MASKED_LENGTH) this.values.add(t);
      if (v.length >= MIN_MASKED_LENGTH) this.values.add(v);
    }
  }

  text(input: string): string {
    let out = input;
    for (const v of [...this.values].sort((a, b) => b.length - a.length)) {
      out = out.split(v).join('[REDACTED:field]');
      // The same value as it appears inside JSON or an HTML attribute.
      const escaped = JSON.stringify(v).slice(1, -1);
      if (escaped !== v) out = out.split(escaped).join('[REDACTED:field]');
    }
    return redactText(out, this.rules);
  }

  /** A request URL: masked like text, and a query or fragment value under a secret key is dropped whole. */
  url(input: string): string {
    const [base = '', ...rest] = input.split(/(?=[?#])/);
    const part = (query: string) =>
      query
        .slice(1)
        .split('&')
        .map((pair) => {
          const at = pair.indexOf('=');
          if (at < 0) return this.text(pair);
          const name = pair.slice(0, at);
          if (this.rules.keys.includes(name.toLowerCase())) return `${name}=[REDACTED:key]`;
          const raw = pair.slice(at + 1);
          let value = raw;
          try {
            value = decodeURIComponent(raw.replace(/\+/g, ' '));
          } catch {
            // A badly encoded value is masked as it is written.
          }
          const clean = this.text(value);
          return `${name}=${clean === value ? raw : clean}`;
        })
        .join('&');
    return this.text(base) + rest.map((q) => q.charAt(0) + part(q)).join('');
  }
}

interface PendingStep {
  text: string;
  start: Date;
  end: Date;
  shot?: Uint8Array;
  dom?: string;
  events: PageEvent[];
}

type PageEvent = { ts: Date } & ({ level: string; text: string } | { method: string; url: string; status?: number; durationMs?: number });

/** Collects per-step screenshots, DOM, console messages and requests while a case runs. `write` stores them as an evidence.v1 bundle. */
export class StepEvidence implements StepObserver, PageSink {
  private readonly steps: PendingStep[] = [];
  private readonly masker: Masker;
  private readonly now: () => Date;
  private failure: string | undefined;

  constructor(masker: Masker, now: () => Date = () => new Date()) {
    this.masker = masker;
    this.now = now;
  }

  get stepCount(): number {
    return this.steps.length;
  }

  start(text: string): void {
    const t = this.now();
    this.steps.push({ text, start: t, end: t, events: [] });
  }

  /** Page events before the first step have no step to belong to and are dropped. */
  console(level: string, text: string): void {
    this.steps.at(-1)?.events.push({ ts: this.now(), level, text });
  }

  network(method: string, url: string, status?: number, durationMs?: number): void {
    this.steps.at(-1)?.events.push({ ts: this.now(), method, url, ...(status === undefined ? {} : { status }), ...(durationMs === undefined ? {} : { durationMs }) });
  }

  async end(driver: Driver, _ok: boolean): Promise<void> {
    const step = this.steps.at(-1);
    if (!step) return;
    if (driver.capture) {
      try {
        const c = await driver.capture(this.masker.rules);
        this.masker.add(c.masked);
        step.shot = c.screenshot;
        step.dom = c.dom;
      } catch {
        // A page that cannot be captured still gets its step entry.
      }
    }
    step.end = this.now();
  }

  /** The reason the case failed, written into the trace. */
  fail(message: string): void {
    this.failure = message;
  }

  /** Writes index.json, per-step files and trace.ndjson under dir. Returns the evidence.v1 index path. */
  write(dir: string, runId: string, recording: Recording): string {
    rmSync(dir, { recursive: true, force: true });
    let clock = new Date(0);
    const rec = new EvidenceRecorder({
      dir,
      runId,
      testId: recording.test_id,
      now: () => clock,
      redact: (text, kind) => (kind === 'url' ? this.masker.url(text) : this.masker.text(text)),
    });
    for (const s of this.steps) {
      clock = s.start;
      rec.startStep(this.masker.text(s.text));
      if (s.shot) rec.capture(s.shot, s.dom === undefined ? undefined : this.masker.text(s.dom));
      for (const e of s.events) {
        clock = e.ts;
        if ('url' in e) rec.network(e.method, e.url, e.status, e.durationMs);
        else rec.console(e.level, e.text);
      }
      clock = s.end;
      rec.endStep();
    }
    const staging = mkdtempSync(join(tmpdir(), 'kaas-qa-trace-'));
    try {
      const file = writeEvidenceFile(staging, 'trace.ndjson', this.masker.text(traceLines(recording, this.failure)), this.masker.rules);
      rec.setTrace(file);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    rec.finish();
    return join(dir, 'index.json');
  }
}

/** One JSON line per recorded action, then the failure when there was one. */
export function traceLines(recording: Recording, failure?: string): string {
  const lines = recording.steps.flatMap((s, step) => s.actions.map((a) => JSON.stringify({ step, ...a })));
  if (failure !== undefined) lines.push(JSON.stringify({ step: Math.max(0, recording.steps.length - 1), error: failure }));
  return lines.join('\n') + '\n';
}
