import type { ApiRoute } from '../types.ts';
import { knowledgeOf, suggest, testsOf } from './tests.ts';

/** Suggested-test cards: knowledge graph features no test covers. Logins appear by persona and secret ref only. */
const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/tests/suggestions',
  scope: 'run.read',
  handler({ store }) {
    const knowledge = knowledgeOf(store);
    return { body: { app: knowledge?.app ?? null, suggestions: suggest(knowledge, testsOf(store)) } };
  },
};
export default route;
