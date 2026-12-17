/** MCP tool fuzz: API fuzzing from an OpenAPI document with Schemathesis. Write scope: it sends traffic and stores findings. */
import { runFuzz, workspaceSpec } from '../../api/index.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'fuzz',
  description: 'Fuzz an API from its OpenAPI document with Schemathesis. Writes one api finding per failed check and returns them.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      spec: { type: 'string', description: 'OpenAPI file inside the project, or an http(s) URL.' },
      base_url: { type: 'string' },
      run_id: { type: 'string' },
      max_examples: { type: 'integer', minimum: 1 },
    },
    required: ['spec', 'base_url'],
    additionalProperties: false,
  },
  async handler(input) {
    let spec: string;
    try {
      spec = workspaceSpec(str(input, 'spec'));
    } catch (e) {
      throw new ToolInputError(e instanceof Error ? e.message : String(e));
    }
    const runId = str(input, 'run_id', false);
    const max = input['max_examples'];
    try {
      const r = await runFuzz(workspace(), {
        spec,
        baseUrl: str(input, 'base_url'),
        ...(runId ? { runId: safeId(runId, 'run_id') } : {}),
        ...(typeof max === 'number' ? { maxExamples: max } : {}),
      });
      return { run_id: r.runId, findings: r.findings };
    } catch (e) {
      throw new ToolInputError(e instanceof Error ? e.message : String(e));
    }
  },
});
