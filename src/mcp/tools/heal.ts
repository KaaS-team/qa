/** MCP tool heal: the agent-facing twin of `kaas-qa heal`. Owned by Q9 with Q4. */
import { applyHeals, listHeals } from '../../cli/ops/heal.ts';
import { defineTool, ToolInputError } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'heal',
  description:
    'Repair specs whose selectors or steps drifted. Without apply, lists the locator heals runs proposed, with the reason and patch. With apply, applies them (or the named tests) to the specs.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      apply: { type: 'boolean', description: 'Apply the heals instead of listing them.' },
      tests: { type: 'array', items: { type: 'string' }, description: 'Test ids to apply. Absent means every pending heal.' },
    },
    additionalProperties: false,
  },
  async handler(input) {
    const ids = Array.isArray(input['tests']) ? input['tests'].map((t) => safeId(String(t), 'test id')) : [];
    if (input['apply'] !== true) {
      if (ids.length > 0) throw new ToolInputError('tests needs apply: true.');
      return { pending: listHeals(workspace()) };
    }
    try {
      return applyHeals(workspace(), ids);
    } catch (e) {
      throw new ToolInputError((e as Error).message);
    }
  },
});
