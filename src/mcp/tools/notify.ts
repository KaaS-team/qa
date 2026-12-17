/** MCP tool notify: the agent-facing twin of `kaas-qa notify`. Owned by A15. */
import { sendDigest, sendFinding } from '../../integrations/notify.ts';
import { defineTool, ToolInputError } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'notify',
  description: 'Post a findings digest for a run, or an alert for one finding, to the Slack or Teams webhook set in config.',
  inputSchema: {
    type: 'object',
    properties: { run_id: { type: 'string' }, finding_id: { type: 'string' } },
    additionalProperties: false,
  },
  async handler(input) {
    const run = input['run_id'];
    const fid = input['finding_id'];
    if ((typeof run === 'string') === (typeof fid === 'string')) throw new ToolInputError('give exactly one of run_id or finding_id.');
    try {
      if (typeof fid === 'string') return await sendFinding(workspace(), safeId(fid, 'finding_id'));
      return await sendDigest(workspace(), `.kaas-qa/runs/${safeId(run as string, 'run_id')}.json`);
    } catch (e) {
      if (e instanceof ToolInputError) throw e;
      throw new ToolInputError((e as Error).message);
    }
  },
});
