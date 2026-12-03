/** MCP tool coverage: the agent-facing twin of `kaas-qa coverage`. Owned by Q9 with Q10. */
import { runCoverage } from '../../coverage/cli.ts';
import { defineTool } from '../types.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'coverage',
  description: 'Visual diff, API tests from OpenAPI, and the persona matrix. Takes the same arguments as `kaas-qa coverage`.',
  inputSchema: {
    type: 'object',
    properties: {
      args: { type: 'array', items: { type: 'string' }, description: 'For example ["visual", "compare"].' },
    },
    required: ['args'],
    additionalProperties: false,
  },
  async handler(input) {
    const args = Array.isArray(input['args']) ? input['args'].map(String) : [];
    // Tools never take a path from the caller: coverage runs in the workspace like every other tool.
    return runCoverage(args, workspace());
  },
});
