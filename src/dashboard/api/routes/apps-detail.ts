import { notFound, type ApiRoute } from '../types.ts';
import { appsBody } from './apps.ts';

/** One application with its environments, by the id /api/v1/apps gives it. */
const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/apps/:id',
  scope: 'run.read',
  handler({ store, params }) {
    const body = appsBody(store.root);
    const app = body.apps.find((a) => a.id === params.id);
    return app ? { body: { app, repo: body.repo } } : notFound('Application');
  },
};
export default route;
