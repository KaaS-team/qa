/** MCP tool run: the agent-facing twin of `kaas-qa run`. Runs the tests and waits for the result. Owned by Q9 with Q1. */
import { startRun, waitForRun } from '../jobs.ts';
import { defineTool, str } from '../types.ts';
import { detailRun } from '../view.ts';
import { getRun } from '../workspace.ts';

export default defineTool({
  name: 'run',
  description:
    'Run tests against a target URL, live or from the replay cache, and wait for the result. Returns each case with what broke. Use runs-start for a run that returns at once.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Base URL of the app to test.' },
      tests: { type: 'array', items: { type: 'string' }, description: 'Test ids. Absent means all tests under qa/.' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  async handler(input) {
    const tests = Array.isArray(input['tests']) ? input['tests'].map(String) : undefined;
    const started = await startRun({ url: str(input, 'url'), tests });
    await waitForRun(started.id);
    return detailRun(getRun(started.id) ?? started);
  },
});
