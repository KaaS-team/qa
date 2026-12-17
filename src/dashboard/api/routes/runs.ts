import { summarizeRun } from '../../data.ts';
import type { ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/runs',
  scope: 'run.read',
  handler: ({ store }) => ({ body: { runs: store.runs().map((r) => summarizeRun(r)) } }),
};
export default route;
