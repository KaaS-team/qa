/** MCP tool voice (experimental): the agent-facing twin of `kaas-qa voice`. */
import { runVoice } from '../../voice/index.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

const runner = () => import('../../runner/run.ts');

export default defineTool({
  name: 'voice',
  description: 'Experimental. Run a scripted caller against a voice agent WebSocket, judge each scenario goal with the model, and return a finding for each goal not met.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      scenario: { type: 'string', description: 'Path of the scenario JSON file, relative to the project folder.' },
      run_id: { type: 'string' },
    },
    required: ['scenario'],
    additionalProperties: false,
  },
  async handler(input) {
    const scenario = str(input, 'scenario');
    if (scenario.startsWith('/') || scenario.split(/[\\/]/).includes('..')) throw new ToolInputError('scenario must be a relative path inside the project folder.');
    const runId = typeof input['run_id'] === 'string' ? safeId(input['run_id'], 'run_id') : undefined;
    const cwd = workspace();
    try {
      const model = async () => (await runner()).modelFromConfig(cwd);
      const r = await runVoice({ cwd, scenarioPath: scenario, model, runId });
      return { run_id: r.runId, passed: r.findings.length === 0, verdicts: r.verdicts, findings: r.findings };
    } catch (e) {
      throw new ToolInputError((e as Error).message);
    }
  },
});
