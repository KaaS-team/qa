/**
 * GET /api/v1/runs/:id/cases/:test: one case's evidence for the web run detail page (ticket B02). The step trace
 * with the agent's reasoning (each step's text), screenshots, console and network logs, and the video. Files are
 * linked through the dashboard's `/files` route, which serves only paths the evidence bundle names.
 */
import type { EvidenceV1 } from '../../../contracts/index.ts';
import { notFound, type ApiRoute } from '../types.ts';

export function fileUrl(runId: string, testId: string, path: string | undefined): string | null {
  if (!path) return null;
  const q = new URLSearchParams({ run: runId, test: testId, path });
  return `/files?${q.toString()}`;
}

export function caseView(bundle: EvidenceV1, what_broke: string | null) {
  const f = (p: string | undefined) => fileUrl(bundle.run_id, bundle.test_id, p);
  const steps = [...bundle.steps].sort((a, b) => a.index - b.index);
  return {
    run_id: bundle.run_id,
    test_id: bundle.test_id,
    what_broke,
    video_url: f(bundle.video_path),
    trace_url: f(bundle.trace_path),
    steps: steps.map((s) => ({
      index: s.index,
      text: s.text,
      started_at: s.started_at,
      duration_ms: s.duration_ms,
      screenshot_url: f(s.screenshot_path),
      console: s.console,
      network: s.network,
      errors: s.console.filter((c) => c.level === 'error').length + s.network.filter((n) => typeof n.status === 'number' && n.status >= 400).length,
    })),
  };
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/runs/:id/cases/:test',
  scope: 'run.read',
  handler({ store, params }) {
    const run = store.run(params.id as string);
    const c = run?.cases.find((x) => x.test_id === params.test);
    if (!run || !c) return notFound('Case');
    let found;
    try {
      found = store.evidence(run.id, c.test_id);
    } catch {
      found = undefined;
    }
    if (!found) return notFound('Evidence');
    const broke = c.status === 'failed' || c.status === 'error' ? (store.messages(run.id)[c.test_id] ?? 'No detail was recorded.') : null;
    return { body: { case: { test_id: c.test_id, status: c.status, duration_ms: c.duration_ms ?? null }, ...caseView(found.bundle, broke) } };
  },
};
export default route;
