import { summarizeCases } from '../../data.ts';
import type { ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/cases',
  scope: 'run.read',
  handler: ({ store }) => ({ body: { cases: summarizeCases(store.tests(), store.runs(), (id) => store.quarantined(id)) } }),
};
export default route;
