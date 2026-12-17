/**
 * `/api/v1/visual/:step`: one step's review state with its baseline, actual and diff screenshots as data URLs. The
 * API answers JSON only and the web app's CSP allows `img-src 'self' data:`, so images travel inside the reply. A
 * screenshot over MAX_IMAGE_BYTES is left out and named in `tooLarge`.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { stepFile, visualPaths } from '../../../coverage/visual.ts';
import { notFound, type ApiRoute } from '../types.ts';
import { reviewSteps, visualRoot } from './visual.ts';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

type Kind = 'baseline' | 'actual' | 'diff';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/visual/:step',
  scope: 'run.read',
  handler({ store, params }) {
    const name = params.step ?? '';
    let file: string;
    try {
      file = stepFile(name);
    } catch {
      return notFound('Visual step');
    }
    // Only a name that is already one safe path segment can match a screenshot.
    if (file !== `${name}.png`) return notFound('Visual step');
    let step;
    try {
      step = reviewSteps(store.root).find((s) => s.step === name);
    } catch (e) {
      return { status: 500, body: { error: `Could not read the visual folder: ${e instanceof Error ? e.message : String(e)}` } };
    }
    if (!step) return notFound('Visual step');
    const p = visualPaths(visualRoot(store.root));
    const images: Partial<Record<Kind, string>> = {};
    const tooLarge: Kind[] = [];
    for (const kind of ['baseline', 'actual', 'diff'] as const) {
      if (!step.has[kind]) continue;
      const path = join(p[kind], file);
      if (statSync(path).size > MAX_IMAGE_BYTES) {
        tooLarge.push(kind);
        continue;
      }
      images[kind] = `data:image/png;base64,${readFileSync(path).toString('base64')}`;
    }
    return { body: { step, images, tooLarge } };
  },
};
export default route;
