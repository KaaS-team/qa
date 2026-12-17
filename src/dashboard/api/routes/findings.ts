import { readFindings } from '../../../modes/findings.ts';
import type { ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/findings',
  scope: 'run.read',
  handler({ store, query }) {
    const run = query.get('run') ?? undefined;
    return { body: { findings: readFindings(store.root, run) } };
  },
};
export default route;
