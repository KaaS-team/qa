/** MCP tool explore: the agent-facing twin of `kaas-qa explore`. Owned by Q9 with Q3. */
import { explore } from '../../explore/index.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'explore',
  description: 'Crawl the app and write its knowledge graph and draft tests under .kaas-qa/.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Base URL of the app.' },
      login: { type: 'string', description: 'Login profile name to record.' },
      budget: { type: 'integer', minimum: 1, description: 'Maximum pages to visit.' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  async handler(input) {
    const url = str(input, 'url');
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new ToolInputError('url must be an http or https URL.');
    let r;
    try {
      // The workspace, not the server process folder, so knowledge-get and cases-list see what explore wrote.
      r = await explore({
        url,
        login: typeof input.login === 'string' ? input.login : undefined,
        budget: typeof input.budget === 'number' ? input.budget : undefined,
        cwd: workspace(),
      });
    } catch (e) {
      if ((e as Error).message === 'fetch failed') throw new ToolInputError(`Could not reach ${url}. Check that the app is running.`);
      throw e;
    }
    return { routes: r.knowledge.routes.length, features: r.knowledge.features.length, drafts: r.drafts.map((d) => d.id), truncated: r.truncated };
  },
});
