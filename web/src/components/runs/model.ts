/**
 * Pure helpers for the runs list and run detail pages (ticket B02): the API shapes, filter state from the URL,
 * links and share links, and how a duration or a status reads. No DOM here, so test/web-runs.test.ts runs it in Node.
 */

export const OUTCOMES = ['passed', 'failed', 'running', 'cancelled'] as const;
export const TRIGGERS = ['pr', 'schedule', 'manual', 'mcp'] as const;
export const MODES = ['web', 'mobile', 'api', 'load', 'visual', 'a11y', 'security', 'llm-eval', 'voice'] as const;

export interface RunRow {
  id: string;
  status: string;
  outcome: string;
  trigger: string;
  mode: string;
  target_url: string;
  commit: string;
  cache_mode: string;
  started_at: string;
  ended_at: string | null;
  duration_ms: number | null;
  total: number;
  passed: number;
  failed: number;
  tests: string[];
}

export interface RunsBody {
  runs: RunRow[];
  total: number;
  facets: { outcome: Record<string, number>; trigger: Record<string, number>; mode: Record<string, number> };
}

export interface CaseRow {
  test_id: string;
  status: string;
  duration_ms: number | null;
  cache_hit: boolean | null;
  what_broke: string | null;
  has_evidence: boolean;
}

export interface RunViewBody {
  run: RunRow;
  trace: { id: string | null; url: string | null };
  cases: CaseRow[];
}

export interface ConsoleEntry {
  level: string;
  text: string;
  ts?: string;
}

export interface NetworkEntry {
  method: string;
  url: string;
  status?: number;
  duration_ms?: number;
  redacted: boolean;
}

export interface StepView {
  index: number;
  text: string;
  started_at: string;
  duration_ms: number;
  screenshot_url: string | null;
  console: ConsoleEntry[];
  network: NetworkEntry[];
  errors: number;
}

export interface CaseBody {
  case: { test_id: string; status: string; duration_ms: number | null };
  run_id: string;
  test_id: string;
  what_broke: string | null;
  video_url: string | null;
  trace_url: string | null;
  steps: StepView[];
}

/** The video's first frame before it plays: the first step's screenshot, so the player never shows a blank or a spinner. */
export function posterOf(body: Pick<CaseBody, 'steps'>): string | null {
  return body.steps.find((s) => s.screenshot_url)?.screenshot_url ?? null;
}

export interface Filters {
  outcome: string;
  trigger: string;
  mode: string;
  q: string;
}

const pick = (v: string | null, allowed: readonly string[]): string => (v && allowed.includes(v) ? v : '');

/** Filter state from the page URL. Unknown values are dropped, so a stale link still shows runs. */
export function filtersFrom(search: string | URLSearchParams): Filters {
  const p = typeof search === 'string' ? new URLSearchParams(search) : search;
  return {
    outcome: pick(p.get('outcome'), OUTCOMES),
    trigger: pick(p.get('trigger'), TRIGGERS),
    mode: pick(p.get('mode'), MODES),
    q: (p.get('q') ?? '').trim().slice(0, 200),
  };
}

/** Only the set filters, in a fixed order, so equal filters give equal URLs. */
export function filterQuery(f: Filters): string {
  const p = new URLSearchParams();
  for (const k of ['outcome', 'trigger', 'mode', 'q'] as const) if (f[k]) p.set(k, f[k]);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** The API path for the list: `runs` plus the same query the page carries. */
export const runsApiPath = (f: Filters): string => `runs${filterQuery(f)}`;

export const isFiltered = (f: Filters): boolean => Boolean(f.outcome || f.trigger || f.mode || f.q);

export interface DetailState {
  run: string;
  test: string;
  step: number | null;
  tab: 'console' | 'network';
}

/** The run detail state from its URL: `?id=<run>&case=<test>&step=<n>&tab=console|network`. */
export function detailFrom(search: string | URLSearchParams): DetailState {
  const p = typeof search === 'string' ? new URLSearchParams(search) : search;
  const step = Number(p.get('step'));
  return {
    run: (p.get('id') ?? '').trim(),
    test: (p.get('case') ?? '').trim(),
    step: p.get('step') !== null && Number.isInteger(step) && step >= 0 ? step : null,
    tab: p.get('tab') === 'network' ? 'network' : 'console',
  };
}

/** The run detail page link. The page is static, so the run id rides in the query. */
export function detailHref(s: Partial<DetailState> & { run: string }): string {
  const p = new URLSearchParams({ id: s.run });
  if (s.test) p.set('case', s.test);
  if (s.test && s.step !== null && s.step !== undefined) p.set('step', String(s.step));
  if (s.test && s.tab === 'network') p.set('tab', 'network');
  return `/runs/run/?${p.toString()}`;
}

/** The absolute link a teammate opens to land on the same run, case, step and tab. */
export const shareUrl = (origin: string, s: Partial<DetailState> & { run: string }): string => `${origin.replace(/\/+$/, '')}${detailHref(s)}`;

/** The API paths for the detail page. Ids are encoded as one path segment each. */
export const runViewPath = (run: string): string => `runs/${encodeURIComponent(run)}/view`;
export const casePath = (run: string, test: string): string => `runs/${encodeURIComponent(run)}/cases/${encodeURIComponent(test)}`;

/** Which case to open first: the one asked for, else the first that failed with evidence, else the first with evidence. */
export function pickCase(cases: CaseRow[], wanted: string): string {
  if (wanted && cases.some((c) => c.test_id === wanted)) return wanted;
  const bad = cases.find((c) => (c.status === 'failed' || c.status === 'error') && c.has_evidence);
  return (bad ?? cases.find((c) => c.has_evidence) ?? cases[0])?.test_id ?? '';
}

/** Which step to show first: the one asked for, else the first with an error, else the last one. */
export function pickStep(steps: StepView[], wanted: number | null): number | null {
  if (!steps.length) return null;
  if (wanted !== null && steps.some((s) => s.index === wanted)) return wanted;
  return (steps.find((s) => s.errors > 0) ?? steps[steps.length - 1])!.index;
}

export type Tone = 'ok' | 'bad' | 'warn' | 'mute';

/** The chip colour for a run outcome or a case status. */
export function tone(status: string): Tone {
  if (status === 'passed') return 'ok';
  if (status === 'failed' || status === 'error') return 'bad';
  if (status === 'running' || status === 'queued') return 'warn';
  return 'mute';
}

/** Sentence case for a status word: `failed` reads Failed. */
export const label = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1).replace(/-/g, ' ') : s);

const NAMES: Record<string, string> = { pr: 'Pull request', mcp: 'MCP', api: 'API', a11y: 'Accessibility', 'llm-eval': 'LLM eval' };

/** How a trigger or mode reads: `pr` is Pull request, `a11y` Accessibility, the rest in sentence case. */
export const nameOf = (s: string): string => NAMES[s] ?? label(s);

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

/** How long ago, in words, for the list. Falls back to the date past a week. */
export function ago(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toISOString().slice(0, 10);
}

export const shortSha = (sha: string): string => sha.slice(0, 7);

/** Only http(s) links leave the app; anything else renders as text. */
export function safeHref(u: string | null | undefined): string | null {
  if (!u) return null;
  if (u.startsWith('/') && !u.startsWith('//')) return u;
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.href : null;
  } catch {
    return null;
  }
}

/** The empty state for the list: no runs at all, or none that match. */
export function emptyText(f: Filters, total: number): { title: string; body: string } {
  if (total === 0) return { title: 'No runs yet', body: 'Runs appear here once kaas-qa run or CI records one.' };
  return isFiltered(f) ? { title: 'No runs match', body: 'Clear a filter or search for something else.' } : { title: 'No runs', body: '' };
}
