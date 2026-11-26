/** MCP tool issues-create: record an issue by hand. Write scope. */
import type { Issue } from '../jobs.ts';
import { defineTool, str } from '../types.ts';
import { nextId, readCollection, writeCollection } from '../workspace.ts';

export default defineTool({
  name: 'issues-create',
  description: 'Record an issue that a run did not find on its own.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: { title: { type: 'string' }, summary: { type: 'string' }, test_id: { type: 'string' } },
    required: ['title', 'summary'],
    additionalProperties: false,
  },
  async handler(input) {
    const issues = readCollection<Issue>('issues');
    const issue: Issue = {
      id: nextId('issue', issues),
      title: str(input, 'title'),
      summary: str(input, 'summary'),
      status: 'open',
      comments: [],
      created_at: new Date().toISOString(),
      ...(typeof input['test_id'] === 'string' ? { test_id: input['test_id'] } : {}),
    };
    writeCollection('issues', [...issues, issue]);
    return issue;
  },
});
