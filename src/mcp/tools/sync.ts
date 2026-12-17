/** MCP tool sync: the agent-facing twin of `kaas-qa sync`. Owned by A16. */
import { defineTool, ToolInputError } from '../types.ts';
import { runSync } from '../../tracker/index.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'sync',
  description: 'Turn findings into issues (open, resolved, ignored; one per fingerprint) and sync them with Jira or Linear. config names a tracker config file. dryRun changes nothing.',
  inputSchema: {
    type: 'object',
    properties: { config: { type: 'string' }, resolveAfter: { type: 'integer', minimum: 1 }, dryRun: { type: 'boolean' } },
    additionalProperties: false,
  },
  async handler(input) {
    try {
      return await runSync(workspace(), {
        config: typeof input['config'] === 'string' ? input['config'] : undefined,
        resolveAfter: typeof input['resolveAfter'] === 'number' ? input['resolveAfter'] : undefined,
        dryRun: input['dryRun'] === true,
      });
    } catch (e) {
      throw new ToolInputError(e instanceof Error ? e.message : 'sync failed');
    }
  },
});
