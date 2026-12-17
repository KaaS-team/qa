/** MCP tool security: the passive ZAP baseline scan against an allowlisted target. Write scope. */
import { runSecurity, TargetRefused } from '../../security/index.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'security',
  description: 'Security smoke test: run the passive ZAP baseline scan (no attacks, not a pentest) on a target listed in security.allowed_targets, and return its findings.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: { target: { type: 'string', description: 'http or https URL, allowlisted in config.' } },
    required: ['target'],
    additionalProperties: false,
  },
  async handler(input) {
    try {
      const r = await runSecurity({ cwd: workspace(), target: str(input, 'target') });
      return { run_id: r.runId, report: r.report, findings: r.findings };
    } catch (e) {
      if (e instanceof TargetRefused) throw new ToolInputError(e.message);
      throw e;
    }
  },
});
