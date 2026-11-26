/** MCP tool pr: the agent-facing twin of `kaas-qa pr`. Owned by Q9 with Q5. */
import { runPr } from '../../pr/index.ts';
import { defineTool } from '../types.ts';

export default defineTool({
  name: 'pr',
  description: 'Verdict for the flows a pull request reaches. Returns verdict.v1 with repro steps for a coding agent.',
  inputSchema: {
    type: 'object',
    properties: {
      base: { type: 'string' },
      head: { type: 'string' },
      url: { type: 'string' },
      repo: { type: 'string' },
      number: { type: 'integer' },
      run: { type: 'string' },
    },
    required: ['base', 'url', 'repo', 'number'],
    additionalProperties: false,
  },
  async handler(input) {
    const r = await runPr({
      cwd: process.cwd(),
      base: String(input['base']),
      head: String(input['head'] ?? 'HEAD'),
      url: String(input['url']),
      repo: String(input['repo']),
      number: Number(input['number']),
      runPath: input['run'] ? String(input['run']) : undefined,
    });
    return r.verdict;
  },
});
