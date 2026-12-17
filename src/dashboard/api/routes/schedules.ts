import type { ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/schedules',
  scope: 'run.read',
  handler: ({ store }) => ({ body: { schedules: store.schedules() } }),
};
export default route;
