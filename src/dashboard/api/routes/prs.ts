/**
 * Pull requests for the web app: one row per verdict.v1 with its outcome, its risk label and the live
 * checklist, rebuilt from the run behind the verdict so a run still in progress shows pending lines.
 * `?outcome=` keeps one outcome. Ids, flow names and statuses only, never a secret.
 */
import type { VerdictV1 } from '../../../contracts/index.ts';
import type { ChecklistItem } from '../../../github/checklist.ts';
import { buildChecklist, computeOutcome } from '../../../pr/risk.ts';
import type { Store } from '../../data.ts';
import type { ApiRoute } from '../types.ts';

export type PrOutcome = NonNullable<VerdictV1['outcome']>;
export type PrRisk = NonNullable<VerdictV1['risk']>;

export interface PrRow {
  repo: string;
  number: number;
  head_sha: string;
  verdict: VerdictV1['verdict'];
  outcome: PrOutcome;
  /** Null for a verdict written before risk existed: the page shows no label rather than a guess. */
  risk: PrRisk | null;
  /** True while any checklist line is still pending, so the page keeps polling. */
  live: boolean;
  run_id: string;
  summary: string;
  affected_flows: string[];
  checklist: ChecklistItem[];
}

const OUTCOMES: PrOutcome[] = ['fully-verified', 'partially-verified', 'bugs-found', 'cant-verify'];

/** The checklist from the verdict's run: every test in an affected flow, one line each. */
export function prRow(store: Store, v: VerdictV1): PrRow {
  const flows = new Set(v.affected_flows);
  const ids = store
    .tests()
    .filter((t) => flows.has(t.flow))
    .map((t) => t.id);
  const flowOf = new Map(store.tests().map((t) => [t.id, t.flow]));
  const run = v.run_id ? store.run(v.run_id) : undefined;
  const checklist = buildChecklist(ids, (id) => flowOf.get(id) ?? id, run);
  return {
    repo: v.pr.repo,
    number: v.pr.number,
    head_sha: v.pr.head_sha,
    verdict: v.verdict,
    outcome: v.outcome ?? computeOutcome(v.verdict, checklist),
    risk: v.risk ?? null,
    live: checklist.some((i) => i.status === 'pending') && v.verdict !== 'skipped',
    run_id: v.run_id,
    summary: v.for_agent.summary || v.reasons.map((r) => r.message).join(' '),
    affected_flows: v.affected_flows,
    checklist,
  };
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/prs',
  scope: 'run.read',
  handler({ store, query }) {
    const want = query.get('outcome');
    if (want && !OUTCOMES.includes(want as PrOutcome)) return { status: 400, body: { error: `outcome must be one of ${OUTCOMES.join(', ')}.` } };
    const prs = store
      .verdicts()
      .map((v) => prRow(store, v))
      .filter((p) => !want || p.outcome === want);
    return { body: { prs } };
  },
};
export default route;
