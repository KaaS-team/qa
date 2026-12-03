/** MCP tool file-bug: the agent-facing twin of `kaas-qa file-bug`. Owned by Q6. */
import { defineTool } from '../types.ts';
import { fileBugFromInput } from '../../integrations/file-bug.ts';
import { planIssue } from '../../tracker/index.ts';

export default defineTool({
  name: 'file-bug',
  description: 'File a bug to Jira or Linear, skipping duplicates by fingerprint. dryRun returns the issue it would file, with no token read and no network call.',
  inputSchema: {
    type: 'object',
    required: ['tracker', 'tokenFile', 'bug'],
    properties: {
      tracker: { enum: ['jira', 'linear'] },
      site: { type: 'string' },
      project: { type: 'string' },
      teamId: { type: 'string' },
      email: { type: 'string' },
      tokenFile: { type: 'string' },
      bug: { type: 'object' },
      dryRun: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  handler: async (input) => {
    const { dryRun, ...rest } = input;
    return dryRun === true ? { dryRun: true, planned: planIssue(rest) } : fileBugFromInput(rest);
  },
});
