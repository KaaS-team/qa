/** MCP tool issues-update: change an issue's status or add a comment. Write scope. Issues are never deleted. */
import type { Issue } from '../jobs.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { readCollection, writeCollection } from '../workspace.ts';

export default defineTool({
  name: 'issues-update',
  description: 'Set an issue status (open, fixed, wont-fix) or add a comment. Issues cannot be deleted.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: { issue_id: { type: 'string' }, status: { enum: ['open', 'fixed', 'wont-fix'] }, comment: { type: 'string' } },
    required: ['issue_id'],
    additionalProperties: false,
  },
  async handler(input) {
    const issues = readCollection<Issue>('issues');
    const issue = issues.find((i) => i.id === str(input, 'issue_id'));
    if (!issue) throw new ToolInputError('No such issue.');
    if (typeof input['status'] === 'string') issue.status = input['status'] as Issue['status'];
    if (typeof input['comment'] === 'string' && input['comment']) issue.comments.push(input['comment']);
    writeCollection('issues', issues);
    return issue;
  },
});
