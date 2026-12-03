/** MCP tool evidence-get: the evidence bundle for one case of one run. Read scope. */
import { caseMessage } from '../jobs.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { getRun, readEvidence } from '../workspace.ts';

export default defineTool({
  name: 'evidence-get',
  description: 'Get the evidence for one case: each step with console errors and failing requests, plus what broke. Secrets are already scrubbed.',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: { run_id: { type: 'string' }, test_id: { type: 'string' } },
    required: ['run_id', 'test_id'],
    additionalProperties: false,
  },
  async handler(input) {
    const runId = str(input, 'run_id');
    const testId = str(input, 'test_id');
    const run = getRun(runId);
    if (!run?.cases.some((c) => c.test_id === testId)) throw new ToolInputError('No such case in that run.');
    const ev = readEvidence(runId, testId);
    const base = { run_id: runId, test_id: testId, what_broke: caseMessage(runId, testId) ?? null };
    if (!ev) return { ...base, available: false, steps: [] };
    const steps = ev.steps.map((s) => ({
      index: s.index,
      text: s.text,
      console_errors: s.console.filter((c) => c.level === 'error').map((c) => c.text),
      failed_requests: s.network.filter((n) => n.status === undefined || n.status >= 400).map((n) => `${n.method} ${n.url} ${n.status ?? 'no response'}`),
      screenshot: s.screenshot_path ?? null,
    }));
    return { ...base, available: true, steps };
  },
});
