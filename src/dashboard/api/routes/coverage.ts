import type { ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/coverage',
  scope: 'run.read',
  handler: ({ store }) => ({ body: { risk: store.risk() } }),
};
export default route;
