/** MCP tool coverage: the agent-facing twin of `kaas-qa coverage`. Owned by Q9 with Q10. */
import { runCoverage } from '../../coverage/cli.ts';
import { defineTool } from '../types.ts';

export default defineTool({
  name: 'coverage',
  description: 'Visual diff, API tests from OpenAPI, and the persona matrix. Takes the same arguments as `kaas-qa coverage`.',
  inputSchema: {
    type: 'object',
    properties: {
      args: { type: 'array', items: { type: 'string' }, description: 'For example ["visual", "compare"].' },
      cwd: { type: 'string' },
    },
    required: ['args'],
    additionalProperties: false,
  },
  async handler(input) {
    const args = Array.isArray(input['args']) ? input['args'].map(String) : [];
    const cwd = typeof input['cwd'] === 'string' ? input['cwd'] : process.cwd();
    return runCoverage(args, cwd);
  },
});
