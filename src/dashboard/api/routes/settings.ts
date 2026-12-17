import { readSetup } from '../../pages/setup-config.ts';
import type { ApiRoute } from '../types.ts';

/** Read only. Setup holds login and inbox secret refs, so it needs settings.write like the setup pages. */
const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/settings',
  scope: 'settings.write',
  handler({ store }) {
    const r = readSetup(store.root);
    return { body: { setup: r.setup, exists: r.exists, ...(r.error ? { error: 'The config file cannot be read.' } : {}) } };
  },
};
export default route;
