/**
 * Pure view helpers for the home and insights pages. They turn `/api/v1/insights` and `/api/v1/insights/home`
 * bodies into text and chart geometry, with no DOM, so test/web-insights.test.ts runs them in Node.
 */

export type Tone = 'fail' | 'wait' | 'info' | 'pass';

export interface TaskCard {
  id: string;
  tone: 'fail' | 'wait' | 'info';
  title: string;
  detail: string;
  href: string;
  count: number;
}

export interface TrendPoint {
  date: string;
  percent: number;
}

export interface LastNight {
  id: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  total: number;
  passed: number;
  failed: number;
  failures: string[];
}

export interface HomeBody {
  tasks: TaskCard[];
  trend: TrendPoint[];
  last_night: LastNight | null;
}

export interface CoverageDay {
  date: string;
  runs: number;
  tests_run: number;
  tests_total: number;
  percent: number;
  passed: number;
  failed: number;
}

export interface TimeSaved {
  cases: number;
  manual_ms_per_case: number;
  automated_ms: number;
  saved_ms: number;
  cache_hits: number;
  assumption: string;
}

export interface FlakyTest {
  test_id: string;
  title: string;
  runs: number;
  passed: number;
  pass_rate: number;
  quarantined: boolean;
  flips: number;
  last_status: string;
}

export interface InsightsBody {
  coverage: CoverageDay[];
  time_saved: TimeSaved;
  flaky: FlakyTest[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A duration a person reads at a glance: `under a minute`, `45 min`, `3 h 12 min`. */
export function formatDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** `2026-11-26` as `26 Nov`, read in UTC so every viewer sees the same day. */
export function shortDate(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** Polyline points for a 0 to 100 series in a w by h box, with `pad` kept clear at the edges. One point draws flat. */
export function sparkPoints(values: number[], w: number, h: number, pad = 2): string {
  if (values.length === 0) return '';
  const y = (v: number) => +(pad + (h - 2 * pad) * (1 - Math.min(100, Math.max(0, v)) / 100)).toFixed(1);
  if (values.length === 1) return `${pad},${y(values[0]!)} ${w - pad},${y(values[0]!)}`;
  const step = (w - 2 * pad) / (values.length - 1);
  return values.map((v, i) => `${+(pad + i * step).toFixed(1)},${y(v)}`).join(' ');
}

/** One sentence on where coverage is heading. */
export function trendNote(trend: TrendPoint[]): string {
  if (trend.length === 0) return 'No finished runs yet.';
  const last = trend[trend.length - 1]!;
  if (trend.length === 1) return `${last.percent}% of tests ran on ${shortDate(last.date)}.`;
  const delta = last.percent - trend[0]!.percent;
  const span = plural(trend.length, 'day');
  if (delta === 0) return `Steady at ${last.percent}% over ${span}.`;
  return `${delta > 0 ? 'Up' : 'Down'} ${plural(Math.abs(delta), 'point')} to ${last.percent}% over ${span}.`;
}

export interface LastNightView {
  tone: Tone;
  headline: string;
  detail: string;
  href: string;
}

export function lastNightView(run: LastNight | null): LastNightView | null {
  if (!run) return null;
  const href = `/runs/${encodeURIComponent(run.id)}/`;
  if (run.status === 'running') return { tone: 'wait', headline: 'Still running', detail: `${run.passed} of ${run.total} passed so far.`, href };
  if (run.status === 'cancelled') return { tone: 'info', headline: 'Cancelled', detail: `${run.passed} of ${run.total} passed before it stopped.`, href };
  if (run.failed > 0) {
    const shown = run.failures.slice(0, 3).join(', ') + (run.failures.length > 3 ? ` and ${run.failures.length - 3} more` : '');
    return { tone: 'fail', headline: `${plural(run.failed, 'test')} failed`, detail: `${run.passed} of ${run.total} passed. Failed: ${shown}.`, href };
  }
  return { tone: 'pass', headline: 'All passed', detail: `${run.passed} of ${run.total} passed.`, href };
}

export interface Bar {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The percent written over the bar. */
  value: string;
  /** The date written under the bar, or empty when there are too many days to name each one. */
  day: string;
  label: string;
}

/**
 * Bars for coverage per day in a w by h box, oldest on the left. Each bar sits in its own slot and is at most
 * maxWidth wide, so two days read as two bars and not two walls. With many days only about seven are named.
 */
export function coverageBars(days: CoverageDay[], w: number, h: number, gap = 4, maxWidth = 72): Bar[] {
  if (days.length === 0) return [];
  const slot = w / days.length;
  const width = Math.max(1, Math.min(maxWidth, slot - gap));
  const every = Math.ceil(days.length / 7);
  return days.map((d, i) => {
    const height = +((h * Math.min(100, Math.max(0, d.percent))) / 100).toFixed(1);
    const named = i % every === 0 || i === days.length - 1;
    return {
      x: +(i * slot + (slot - width) / 2).toFixed(1),
      y: +(h - height).toFixed(1),
      width: +width.toFixed(1),
      height,
      value: `${d.percent}%`,
      day: named ? shortDate(d.date) : '',
      label: `${shortDate(d.date)}: ${d.tests_run} of ${d.tests_total} tests ran (${d.percent}%), ${d.passed} passed, ${d.failed} failed`,
    };
  });
}

export interface Stat {
  label: string;
  value: string;
  note: string;
}

export function timeSavedStats(t: TimeSaved): Stat[] {
  return [
    { label: 'Time saved', value: formatDuration(t.saved_ms), note: t.assumption },
    { label: 'Cases run', value: String(t.cases), note: `Machine time ${formatDuration(t.automated_ms)}.` },
    { label: 'Replayed from cache', value: String(t.cache_hits), note: 'Cases that made no model call.' },
  ];
}

/** The flaky row's name: the test title, with its id under it only when the two differ. */
export function flakyName(f: Pick<FlakyTest, 'title' | 'test_id'>): { title: string; id?: string } {
  return f.title && f.title !== f.test_id ? { title: f.title, id: f.test_id } : { title: f.test_id };
}

export function flakyNote(f: FlakyTest): string {
  const state = f.quarantined ? 'Quarantined: a failure does not block.' : 'Watching: not quarantined yet.';
  return `${state} Changed outcome ${plural(f.flips, 'time')} in ${plural(f.runs, 'run')}.`;
}

/** Nothing to show yet: no tests, no runs. The page then shows its empty state instead of empty sections. */
export function isEmptyHome(body: HomeBody): boolean {
  return body.trend.length === 0 && body.last_night === null && body.tasks.every((t) => t.id === 'start');
}

export function isEmptyInsights(body: InsightsBody): boolean {
  return body.coverage.length === 0 && body.time_saved.cases === 0 && body.flaky.length === 0;
}
