/** MCP tool issues-get: one issue. Read scope. */
import type { Issue } from '../jobs.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { readCollection } from '../workspace.ts';

export default defineTool({
  name: 'issues-get',
  description: 'Get one issue with what broke, the run and test it came from, and comments.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { issue_id: { type: 'string' } }, required: ['issue_id'], additionalProperties: false },
  async handler(input) {
    const issue = readCollection<Issue>('issues').find((i) => i.id === str(input, 'issue_id'));
    if (!issue) throw new ToolInputError('No such issue.');
    return issue;
  },
});
