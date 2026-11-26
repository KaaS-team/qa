/** MCP tool explore: the agent-facing twin of `kaas-qa explore`. Owned by Q9 with Q3. */
import { explore } from '../../explore/index.ts';
import { defineTool } from '../types.ts';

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
    const r = await explore({
      url: String(input.url),
      login: typeof input.login === 'string' ? input.login : undefined,
      budget: typeof input.budget === 'number' ? input.budget : undefined,
      cwd: process.cwd(),
    });
    return { routes: r.knowledge.routes.length, features: r.knowledge.features.length, drafts: r.drafts.map((d) => d.id), truncated: r.truncated };
  },
});
