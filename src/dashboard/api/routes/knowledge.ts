import { readKnowledge, setWorkspace } from '../../../mcp/workspace.ts';
import type { ApiRoute } from '../types.ts';

/** knowledge.v1 holds secret refs only, never secrets, so it is safe at run.read. */
const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/knowledge',
  scope: 'run.read',
  handler({ store }) {
    setWorkspace(store.root);
    return { body: { knowledge: readKnowledge() ?? null } };
  },
};
export default route;
