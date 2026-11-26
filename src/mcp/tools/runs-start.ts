/** MCP tool runs-start: start a run in the background and return its id. Write scope. */
import { startRun } from '../jobs.ts';
import { defineTool, str } from '../types.ts';
import { summarizeRun } from '../view.ts';

export default defineTool({
  name: 'runs-start',
  description: 'Start a run of the plain-English tests against a URL. Returns at once with a run id. Poll runs-get until status is finished.',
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
    return summarizeRun(await startRun({ url: str(input, 'url'), tests }));
  },
});
