/**
 * GET /api/v1/mobile/runs/:id: one mobile run, case by case, with each step's screenshot as a link to the dashboard's
 * /files route, which serves only files an evidence bundle names. The Mobile page polls this while the run is going.
 * Owned by B09.
 */
import { summarizeRun } from '../../data.ts';
import { notFound, type ApiRoute } from '../types.ts';
import { targetOf } from './mobile.ts';

export const screenshotUrl = (run: string, test: string, path: string): string =>
  `/files?${new URLSearchParams({ run, test, path }).toString()}`;

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/mobile/runs/:id',
  scope: 'run.read',
  handler({ store, params }) {
    const run = store.run(params.id as string);
    if (!run || run.mode !== 'mobile') return notFound('Mobile run');
    const summary = summarizeRun(run);
    const messages = store.messages(run.id);
    const cases = run.cases.map((c) => {
      let bundle;
      try {
        bundle = store.evidence(run.id, c.test_id)?.bundle;
      } catch {
        bundle = undefined;
      }
      const broke = c.status === 'failed' || c.status === 'error';
      return {
        test_id: c.test_id,
        status: c.status,
        duration_ms: c.duration_ms ?? null,
        message: broke ? (messages[c.test_id] ?? null) : null,
        steps: (bundle?.steps ?? []).map((s) => ({
          index: s.index,
          text: s.text,
          started_at: s.started_at,
          duration_ms: s.duration_ms,
          screenshot: s.screenshot_path ? screenshotUrl(run.id, c.test_id, s.screenshot_path) : null,
        })),
      };
    });
    return { body: { run: { ...summary, target: targetOf(run), running: summary.status === 'running' }, cases } };
  },
};
export default route;
