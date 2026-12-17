import { summarizeRun } from '../../data.ts';
import { notFound, type ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/runs/:id',
  scope: 'run.read',
  handler({ store, params }) {
    const run = store.run(params.id as string);
    return run ? { body: { run, summary: summarizeRun(run), messages: store.messages(run.id) } } : notFound('Run');
  },
};
export default route;
