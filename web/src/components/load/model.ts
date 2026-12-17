/**
 * The load page's view model: formatting and chart geometry over /api/v1/load. Pure, with no DOM, so the browser
 * script draws what this returns and node:test checks it without a browser.
 */

export interface Latency {
  min?: number;
  med?: number;
  avg?: number;
  p90?: number;
  p95?: number;
  max?: number;
}

export interface LoadFinding {
  id: string;
  severity: 'info' | 'minor' | 'major' | 'critical';
  title: string;
  detail?: string;
}

export interface LoadRun {
  id: string;
  at: string;
  latency: Latency;
  requests?: number;
  rps?: number;
  error_rate?: number;
  thresholds: { metric: string; expr: string; ok: boolean }[];
  limits: { p95_ms?: number; error_rate?: number };
  passed: boolean;
  findings: LoadFinding[];
}

export const LATENCY_ORDER: { key: keyof Latency; label: string }[] = [
  { key: 'min', label: 'min' },
  { key: 'med', label: 'median' },
  { key: 'avg', label: 'avg' },
  { key: 'p90', label: 'p90' },
  { key: 'p95', label: 'p95' },
  { key: 'max', label: 'max' },
];

/** 412.6 becomes "413 ms"; 1250 becomes "1.25 s". */
export function fmtMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return 'n/a';
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${Number((ms / 1000).toFixed(2))} s`;
}

/** 0.0123 becomes "1.23%". */
export function fmtRate(rate: number | undefined): string {
  if (rate === undefined || !Number.isFinite(rate)) return 'n/a';
  return `${Number((rate * 100).toFixed(2))}%`;
}

export function fmtCount(n: number | undefined): string {
  return n === undefined || !Number.isFinite(n) ? 'n/a' : Math.round(n).toLocaleString('en-US');
}

/** The chip tone for a run: bad when any threshold failed, ok when all passed, mute when none were set. */
export function runTone(run: Pick<LoadRun, 'thresholds'>): 'ok' | 'bad' | 'mute' {
  if (run.thresholds.length === 0) return 'mute';
  return run.thresholds.every((t) => t.ok) ? 'ok' : 'bad';
}

export function runLabel(run: Pick<LoadRun, 'thresholds'>): string {
  const tone = runTone(run);
  if (tone === 'mute') return 'No thresholds';
  const failed = run.thresholds.filter((t) => !t.ok).length;
  return failed ? `${failed} threshold${failed === 1 ? '' : 's'} failed` : 'Thresholds passed';
}

export interface Bar {
  label: string;
  value: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** True for the p95 bar when it is above the p95 limit. The limit is on p95 only, so no other bar is judged by it. */
  over: boolean;
}

export interface BarChart {
  width: number;
  height: number;
  bars: Bar[];
  /** The y of the p95 limit line, when a limit is set. */
  limitY?: number;
  /** The value the top of the chart stands for. */
  top: number;
}

/** A rounded scale top a little above the largest value, so bars and the limit line never touch the edge. */
export function niceTop(max: number): number {
  if (!(max > 0)) return 1;
  const raw = max * 1.1;
  const step = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * step >= raw) return m * step;
  return 10 * step;
}

/** Bars for each latency figure k6 reported, in LATENCY_ORDER, scaled to the larger of the max value and the limit. */
export function latencyBars(latency: Latency, limitMs: number | undefined, width = 360, height = 160): BarChart {
  const present = LATENCY_ORDER.filter((l) => typeof latency[l.key] === 'number');
  const top = niceTop(Math.max(0, limitMs ?? 0, ...present.map((l) => latency[l.key] as number)));
  const slot = present.length ? width / present.length : width;
  const w = Math.max(4, Math.round(slot * 0.6));
  const scale = (v: number) => Math.round((v / top) * height * 100) / 100;
  const bars = present.map((l, i) => {
    const value = latency[l.key] as number;
    const h = scale(value);
    return { label: l.label, value, x: Math.round(i * slot + (slot - w) / 2), y: Math.round((height - h) * 100) / 100, w, h, over: l.key === 'p95' && limitMs !== undefined && value > limitMs };
  });
  return { width, height, bars, top, ...(limitMs !== undefined ? { limitY: Math.round((height - scale(limitMs)) * 100) / 100 } : {}) };
}

export interface Trend {
  width: number;
  height: number;
  /** SVG polyline points, oldest run on the left. */
  points: string;
  dots: { x: number; y: number; id: string; value: number; over: boolean }[];
  limitY?: number;
  top: number;
}

/** The p95 trend across runs, oldest first. Runs without a p95 are left out. Undefined with fewer than two points. */
export function p95Trend(runs: LoadRun[], width = 360, height = 80): Trend | undefined {
  const pts = [...runs]
    .filter((r) => typeof r.latency.p95 === 'number')
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  if (pts.length < 2) return undefined;
  const limits = pts.map((r) => r.limits.p95_ms).filter((x): x is number => typeof x === 'number');
  const limit = limits.length ? limits[limits.length - 1] : undefined;
  const top = niceTop(Math.max(limit ?? 0, ...pts.map((r) => r.latency.p95 as number)));
  const y = (v: number) => Math.round((height - (v / top) * height) * 100) / 100;
  const step = width / (pts.length - 1);
  const dots = pts.map((r, i) => {
    const value = r.latency.p95 as number;
    const own = r.limits.p95_ms;
    return { x: Math.round(i * step * 100) / 100, y: y(value), id: r.id, value, over: own !== undefined && value > own };
  });
  return { width, height, top, points: dots.map((d) => `${d.x},${d.y}`).join(' '), dots, ...(limit !== undefined ? { limitY: y(limit) } : {}) };
}
