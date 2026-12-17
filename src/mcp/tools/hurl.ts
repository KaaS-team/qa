/** MCP tool hurl: the agent-facing twin of `kaas-qa hurl`. Owned by A07. */
import { findFlows, runFlows } from '../../api/hurl.ts';
import { modelFromConfig } from '../../runner/run.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'hurl',
  description:
    'Compile plain-English API flows (*.api.md) to Hurl, run them against a base URL and return each flow with its findings. Secrets never appear in the cURL export.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Base URL of the API.' },
      flows: { type: 'array', items: { type: 'string' }, description: 'Paths of *.api.md files or folders, relative to the project.' },
      compile_only: { type: 'boolean' },
      run_id: { type: 'string' },
    },
    required: ['url', 'flows'],
    additionalProperties: false,
  },
  async handler(input) {
    const url = str(input, 'url');
    if (!/^https?:\/\//.test(url)) throw new ToolInputError('url must start with http:// or https://.');
    const flows = Array.isArray(input['flows']) ? input['flows'].map(String) : [];
    if (flows.length === 0) throw new ToolInputError('flows is required.');
    for (const f of flows) if (f.startsWith('/') || f.split(/[\\/]/).includes('..')) throw new ToolInputError('flows must stay inside the project.');
    const runId = typeof input['run_id'] === 'string' ? safeId(input['run_id'], 'run_id') : `hurl-${Date.now()}`;
    const cwd = workspace();
    const results = await runFlows(findFlows(flows, cwd), { cwd, baseUrl: url, model: modelFromConfig(cwd), runId, compileOnly: input['compile_only'] === true });
    return { run_id: runId, results: results.map((r) => ({ flow: r.flow, passed: r.passed, findings: r.findings })) };
  },
});
