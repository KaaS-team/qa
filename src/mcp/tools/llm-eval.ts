/** MCP tool llm-eval: the agent-facing twin of `kaas-qa llm-eval`. Runs promptfoo and returns the findings. */
import { runLlmEval } from '../../llm-eval/index.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'llm-eval',
  description: 'Run promptfoo evals (hallucination, jailbreak, PII leak) against an AI endpoint and return a finding for each failed assertion.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      config: { type: 'string', description: 'Path of the promptfoo config, relative to the project folder.' },
      run_id: { type: 'string' },
    },
    required: ['config'],
    additionalProperties: false,
  },
  async handler(input) {
    const config = str(input, 'config');
    if (config.startsWith('/') || config.split(/[\\/]/).includes('..')) throw new ToolInputError('config must be a relative path inside the project folder.');
    const runId = typeof input['run_id'] === 'string' ? safeId(input['run_id'], 'run_id') : undefined;
    try {
      const r = await runLlmEval({ cwd: workspace(), config, runId });
      return { run_id: r.runId, passed: r.findings.length === 0, findings: r.findings };
    } catch (e) {
      throw new ToolInputError((e as Error).message);
    }
  },
});
