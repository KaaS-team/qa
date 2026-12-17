/** GET /api/v1/load/:id: one load run, as in /api/v1/load. */
import { notFound, type ApiRoute } from '../types.ts';
import { loadRun } from './load.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/load/:id',
  scope: 'run.read',
  handler({ store, params }) {
    const run = loadRun(store.root, params.id as string);
    return run ? { body: { run } } : notFound('Load run');
  },
};
export default route;
