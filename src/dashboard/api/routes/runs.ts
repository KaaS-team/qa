/**
 * GET /api/v1/runs: every run, newest first, with filters for the web runs list (ticket B02).
 * `?outcome=passed|failed|running|cancelled`, `?trigger=`, `?mode=`, `?q=` (id, target, commit or test id),
 * `?limit=` (1 to 500). `runs` keeps the A18 summary fields; the extra fields are additive.
 */
import { runOutcome, summarizeRun } from '../../data.ts';
import type { RunV1 } from '../../../contracts/index.ts';
import type { ApiRoute } from '../types.ts';

export const OUTCOMES = ['passed', 'failed', 'running', 'cancelled'] as const;

export function runRow(r: RunV1) {
  const started = Date.parse(r.started_at);
  const ended = r.ended_at ? Date.parse(r.ended_at) : NaN;
  return {
    ...summarizeRun(r),
    outcome: runOutcome(r).label.toLowerCase(),
    mode: r.mode ?? 'web',
    commit: r.commit,
    cache_mode: r.cache_mode,
    duration_ms: Number.isFinite(started) && Number.isFinite(ended) && ended >= started ? ended - started : null,
    tests: r.cases.map((c) => c.test_id),
  };
}

export type RunRow = ReturnType<typeof runRow>;

const count = (rows: RunRow[], key: 'outcome' | 'trigger' | 'mode'): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of rows) out[r[key]] = (out[r[key]] ?? 0) + 1;
  return out;
};

export function filterRuns(rows: RunRow[], query: URLSearchParams): RunRow[] {
  const outcome = query.get('outcome') ?? '';
  const trigger = query.get('trigger') ?? '';
  const mode = query.get('mode') ?? '';
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const limit = Number(query.get('limit') ?? '');
  const out = rows.filter(
    (r) =>
      (!outcome || r.outcome === outcome) &&
      (!trigger || r.trigger === trigger) &&
      (!mode || r.mode === mode) &&
      (!q || [r.id, r.target_url, r.commit, ...r.tests].some((v) => v.toLowerCase().includes(q))),
  );
  return Number.isInteger(limit) && limit >= 1 ? out.slice(0, Math.min(limit, 500)) : out;
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/runs',
  scope: 'run.read',
  handler({ store, query }) {
    const all = store.runs().map(runRow);
    const runs = filterRuns(all, query);
    return { body: { runs, total: all.length, facets: { outcome: count(all, 'outcome'), trigger: count(all, 'trigger'), mode: count(all, 'mode') } } };
  },
};
export default route;
