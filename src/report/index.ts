/**
 * Report export: a run becomes Allure result files and one OpenTelemetry span per test case, so customers can
 * keep results in their own tools. Reads `.kaas-qa/runs/<id>.json` and each case's evidence.v1. No dependency.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { validate, type EvidenceV1, type RunV1 } from '../contracts/index.ts';
import { redactText } from '../redact/index.ts';

const STATE = '.kaas-qa';
const SAFE = /^[A-Za-z0-9._-]{1,120}$/;

type Case = RunV1['cases'][number];

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The named run, or the newest one when no id is given. */
export function loadRun(cwd: string, runId?: string): RunV1 {
  if (runId !== undefined && (!SAFE.test(runId) || runId.includes('..'))) throw new Error(`run id "${runId}" is not valid.`);
  const dir = join(cwd, STATE, 'runs');
  const runs: RunV1[] = [];
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.json') && !n.endsWith('.messages.json'))) {
      const v = readJson(join(dir, f));
      if (v && validate('run.v1', v).length === 0) runs.push(v as RunV1);
    }
  }
  runs.sort((a, b) => b.started_at.localeCompare(a.started_at) || b.id.localeCompare(a.id));
  const run = runId === undefined ? runs[0] : runs.find((r) => r.id === runId);
  if (!run) throw new Error(runId === undefined ? 'No runs found in .kaas-qa/runs.' : `Run "${runId}" not found.`);
  return run;
}

function loadEvidence(cwd: string, run: RunV1, c: Case): EvidenceV1 | undefined {
  const paths: string[] = [];
  if (SAFE.test(run.id) && SAFE.test(c.test_id)) paths.push(join(cwd, STATE, 'evidence', run.id, `${c.test_id}.json`));
  const ref = c.evidence_ref;
  if (ref && !isAbsolute(ref) && !ref.split('/').includes('..')) paths.push(join(cwd, ref));
  for (const p of paths) {
    const v = readJson(p);
    if (v && validate('evidence.v1', v).length === 0) return v as EvidenceV1;
  }
  return undefined;
}

/** Resolves an evidence file path, only if it exists inside the project. */
function inside(cwd: string, p: string | undefined): string | undefined {
  if (!p) return undefined;
  const abs = resolve(cwd, p);
  const rel = relative(resolve(cwd), abs);
  if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(abs)) return undefined;
  return abs;
}

const ms = (iso: string | undefined, fallback: number): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? fallback : t;
};

const ALLURE_STATUS: Record<Case['status'], string> = {
  passed: 'passed',
  failed: 'failed',
  error: 'broken',
  skipped: 'skipped',
  queued: 'unknown',
  running: 'unknown',
};

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.zip': 'application/zip', '.webm': 'video/webm', '.mp4': 'video/mp4' };

interface Attachment { name: string; source: string; type: string }

function uuid(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Writes `<uuid>-result.json` per case, plus copied attachments, into `dir`. Returns the result file paths. */
export function writeAllure(cwd: string, run: RunV1, dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  const runStart = ms(run.started_at, 0);
  const out: string[] = [];
  for (const c of run.cases) {
    const id = uuid(`${run.id}/${c.test_id}`);
    const ev = loadEvidence(cwd, run, c);
    const attachments: Attachment[] = [];
    const attach = (name: string, p: string | undefined): Attachment | undefined => {
      const abs = inside(cwd, p);
      if (!abs) return undefined;
      const source = `${uuid(`${id}/${name}/${abs}`)}-attachment${extname(abs)}`;
      copyFileSync(abs, join(dir, source));
      return { name, source, type: MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream' };
    };
    for (const [name, p] of [['trace', ev?.trace_path], ['video', ev?.video_path]] as const) {
      const a = attach(name, p);
      if (a) attachments.push(a);
    }
    const start = ms(ev?.steps[0]?.started_at, runStart);
    const steps = (ev?.steps ?? []).map((s) => {
      const sStart = ms(s.started_at, start);
      const shot = attach(`step-${s.index}-screenshot`, s.screenshot_path);
      const failedNet = s.network.some((n) => n.status !== undefined && n.status >= 500);
      const failedLog = s.console.some((l) => l.level === 'error');
      return {
        name: redactText(s.text),
        status: c.status === 'passed' ? 'passed' : failedNet || failedLog ? 'failed' : 'passed',
        stage: 'finished',
        start: sStart,
        stop: sStart + s.duration_ms,
        attachments: shot ? [shot] : [],
        steps: [],
      };
    });
    const stepsEnd = steps.reduce((m, s) => Math.max(m, s.stop), start);
    const stop = c.duration_ms !== undefined ? start + c.duration_ms : stepsEnd;
    const result = {
      uuid: id,
      historyId: createHash('md5').update(c.test_id).digest('hex'),
      name: c.test_id,
      fullName: `${run.id}/${c.test_id}`,
      status: ALLURE_STATUS[c.status],
      stage: 'finished',
      start,
      stop,
      labels: [
        { name: 'suite', value: run.mode ?? 'web' },
        { name: 'framework', value: 'kaas-qa' },
        { name: 'tag', value: c.cache_hit ? 'replay' : 'live' },
      ],
      parameters: [{ name: 'target_url', value: run.target_url }, { name: 'commit', value: run.commit }],
      steps,
      attachments,
    };
    const p = join(dir, `${id}-result.json`);
    writeFileSync(p, JSON.stringify(result, null, 2) + '\n');
    out.push(p);
  }
  return out;
}

const hex = (seed: string, bytes: number) => createHash('sha256').update(seed).digest('hex').slice(0, bytes * 2);
const nano = (t: number) => String(BigInt(Math.round(t)) * 1_000_000n);

/** The OTLP/JSON trace body: one span per case, all in one trace per run. */
export function buildOtlp(cwd: string, run: RunV1): unknown {
  const traceId = run.trace_id && /^[0-9a-f]{32}$/.test(run.trace_id) ? run.trace_id : hex(`trace/${run.id}`, 16);
  const runStart = ms(run.started_at, Date.now());
  let cursor = runStart;
  const spans = run.cases.map((c) => {
    const ev = loadEvidence(cwd, run, c);
    const start = ms(ev?.steps[0]?.started_at, cursor);
    const end = start + (c.duration_ms ?? 0);
    cursor = Math.max(cursor, end);
    const bad = c.status === 'failed' || c.status === 'error';
    return {
      traceId,
      spanId: hex(`span/${run.id}/${c.test_id}`, 8),
      name: c.test_id,
      kind: 1,
      startTimeUnixNano: nano(start),
      endTimeUnixNano: nano(end),
      attributes: [
        { key: 'kaas.run.id', value: { stringValue: run.id } },
        { key: 'kaas.test.id', value: { stringValue: c.test_id } },
        { key: 'kaas.test.status', value: { stringValue: c.status } },
        { key: 'kaas.cache_hit', value: { boolValue: c.cache_hit === true } },
        { key: 'kaas.steps', value: { intValue: String(ev?.steps.length ?? 0) } },
      ],
      status: { code: bad ? 2 : c.status === 'passed' ? 1 : 0, ...(bad ? { message: c.status } : {}) },
    };
  });
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'kaas-qa' } }, { key: 'kaas.commit', value: { stringValue: run.commit } }] },
        scopeSpans: [{ scope: { name: 'kaas-qa.report' }, spans }],
      },
    ],
  };
}

/** Sends the spans to `<endpoint>/v1/traces` as OTLP/HTTP JSON. Throws on a bad endpoint or a non-2xx reply. */
export async function sendOtel(cwd: string, run: RunV1, endpoint: string): Promise<number> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`--otel "${endpoint}" is not a URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('--otel must be an http or https URL.');
  if (!url.pathname.endsWith('/v1/traces')) url.pathname = `${url.pathname.replace(/\/$/, '')}/v1/traces`;
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(buildOtlp(cwd, run)) });
  if (!res.ok) throw new Error(`OTLP endpoint replied ${res.status}.`);
  return run.cases.length;
}


