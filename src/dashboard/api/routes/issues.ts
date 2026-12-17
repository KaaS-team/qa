import type { ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/issues',
  scope: 'run.read',
  handler({ store, query }) {
    const status = query.get('status');
    return { body: { issues: store.issues().filter((i) => !status || i.status === status) } };
  },
};
export default route;
