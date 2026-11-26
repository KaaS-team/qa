/** MCP tool issues-list: problems found by runs. Read scope. */
import type { Issue } from '../jobs.ts';
import { defineTool } from '../types.ts';
import { readCollection } from '../workspace.ts';

export default defineTool({
  name: 'issues-list',
  description: 'List issues. A failed case opens one. A later pass marks it fixed. Filter by status.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { status: { enum: ['open', 'fixed', 'wont-fix'] } }, additionalProperties: false },
  async handler(input) {
    const all = readCollection<Issue>('issues');
    return { issues: typeof input['status'] === 'string' ? all.filter((i) => i.status === input['status']) : all };
  },
});
