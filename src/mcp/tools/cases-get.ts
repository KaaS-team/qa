/** MCP tool cases-get: one test case with its steps, expectations and latest result. Read scope. */
import type { TestV1 } from '../../contracts/index.ts';
import { selectTests, caseMessage } from '../jobs.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { listRuns } from '../workspace.ts';

export default defineTool({
  name: 'cases-get',
  description: 'Get one test case: steps, expectations and its latest result.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { test_id: { type: 'string' } }, required: ['test_id'], additionalProperties: false },
  async handler(input) {
    const id = str(input, 'test_id');
    let test: TestV1 | undefined;
    try {
      test = selectTests([id])[0];
    } catch {
      throw new ToolInputError('No such test.');
    }
    if (!test) throw new ToolInputError('No such test.');
    const latest = listRuns().find((r) => r.cases.some((c) => c.test_id === id));
    const c = latest?.cases.find((x) => x.test_id === id);
    return { test, latest: c && latest ? { run_id: latest.id, status: c.status, message: caseMessage(latest.id, id) } : null };
  },
});
