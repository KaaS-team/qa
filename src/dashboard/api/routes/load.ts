/**
 * GET /api/v1/load: every load run with its latency numbers, its thresholds and the findings it raised.
 * A load run is a k6 summary at `.kaas-qa/load/<run>/summary.json` (written by src/load/run.ts). Newest first.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FindingV1 } from '../../../contracts/index.ts';
import { readThresholds } from '../../../load/run.ts';
import { readFindings } from '../../../modes/findings.ts';
import { STATE_DIR } from '../../../runner/run.ts';
import type { ApiRoute } from '../types.ts';

/** Run ids are directory names; anything else is never read. */
export const SAFE_RUN = /^[A-Za-z0-9._-]+$/;

/** Request latency in milliseconds. A key is present only when k6 reported it. */
export interface Latency {
  min?: number;
  med?: number;
  avg?: number;
  p90?: number;
  p95?: number;
  max?: number;
}

export interface LoadRunView {
  id: string;
  /** When the summary was written, ISO 8601. */
  at: string;
  latency: Latency;
  requests?: number;
  /** Requests per second. */
  rps?: number;
  /** Share of failed requests, 0 to 1. */
  error_rate?: number;
  thresholds: { metric: string; expr: string; ok: boolean }[];
  /** Limits read from the thresholds, so the web app can draw them. */
  limits: { p95_ms?: number; error_rate?: number };
  /** True when no threshold failed. */
  passed: boolean;
  findings: FindingV1[];
}

type Metric = Record<string, unknown>;

/** k6 --summary-export puts numbers on the metric; handleSummary nests them under `values`. */
function values(summary: unknown, metric: string): Record<string, number> {
  const m = ((summary as { metrics?: Record<string, Metric> })?.metrics?.[metric] ?? {}) as Metric;
  const v = (m['values'] && typeof m['values'] === 'object' ? m['values'] : m) as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === 'number' && Number.isFinite(x)) out[k] = x;
  return out;
}

const LATENCY_KEYS: [keyof Latency, string][] = [
  ['min', 'min'],
  ['med', 'med'],
  ['avg', 'avg'],
  ['p90', 'p(90)'],
  ['p95', 'p(95)'],
  ['max', 'max'],
];

/** The latency, volume, error rate and limits in one k6 summary. */
export function readSummary(summary: unknown): Omit<LoadRunView, 'id' | 'at' | 'findings'> {
  const d = values(summary, 'http_req_duration');
  const latency: Latency = {};
  for (const [key, k6] of LATENCY_KEYS) if (d[k6] !== undefined) latency[key] = d[k6];
  const reqs = values(summary, 'http_reqs');
  const failed = values(summary, 'http_req_failed');
  const errorRate = failed['rate'] ?? failed['value'];
  const thresholds = readThresholds(summary);
  const limits: LoadRunView['limits'] = {};
  for (const t of thresholds) {
    const p95 = /^p\(95\)\s*<=?\s*([\d.]+)$/.exec(t.expr);
    if (t.metric === 'http_req_duration' && p95) limits.p95_ms = Number(p95[1]);
    const rate = /^rate\s*<=?\s*([\d.]+)$/.exec(t.expr);
    if (t.metric === 'http_req_failed' && rate) limits.error_rate = Number(rate[1]);
  }
  return {
    latency,
    ...(reqs['count'] !== undefined ? { requests: reqs['count'] } : {}),
    ...(reqs['rate'] !== undefined ? { rps: reqs['rate'] } : {}),
    ...(errorRate !== undefined ? { error_rate: errorRate } : {}),
    thresholds,
    limits,
    passed: thresholds.every((t) => t.ok),
  };
}

/** One load run, or undefined when the id is unsafe or has no readable summary. */
export function loadRun(root: string, id: string, findings?: FindingV1[]): LoadRunView | undefined {
  if (!SAFE_RUN.test(id)) return undefined;
  const file = join(root, STATE_DIR, 'load', id, 'summary.json');
  if (!existsSync(file)) return undefined;
  let summary: unknown;
  try {
    summary = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  const own = (findings ?? readFindings(root, id)).filter((f) => f.run_id === id && f.mode === 'load');
  return { id, at: statSync(file).mtime.toISOString(), ...readSummary(summary), findings: own };
}

/** Every readable load run, newest first. */
export function loadRuns(root: string): LoadRunView[] {
  const dir = join(root, STATE_DIR, 'load');
  if (!existsSync(dir)) return [];
  const findings = readFindings(root).filter((f) => f.mode === 'load');
  return readdirSync(dir)
    .map((id) => loadRun(root, id, findings))
    .filter((r): r is LoadRunView => r !== undefined)
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/load',
  scope: 'run.read',
  handler({ store }) {
    return { body: { runs: loadRuns(store.root) } };
  },
};
export default route;
