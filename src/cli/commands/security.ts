/** kaas-qa security: a passive ZAP baseline scan, a security smoke test and not a pentest. Owned by A10. */
import { runSecurity, TargetRefused } from '../../security/index.ts';
import { ToolMissing } from '../../modes/index.ts';
import { defineCommand } from '../types.ts';

export const USAGE = `usage: kaas-qa security --target <url>
Security smoke test: runs the ZAP baseline scan (passive only, no attacks) and writes findings.
The target must be listed in security.allowed_targets in kaas-qa.config.json.
Needs zap-baseline.py (or set KAAS_QA_ZAP_BIN), or Docker with ghcr.io/zaproxy/zaproxy:stable.`;

export default defineCommand({
  name: 'security',
  summary: 'Security smoke test with the passive ZAP baseline scan.',
  owner: 'A10',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE);
      return 0;
    }
    const i = ctx.argv.indexOf('--target');
    const target = i >= 0 ? ctx.argv[i + 1] : undefined;
    if (!target) {
      ctx.err(USAGE);
      return 1;
    }
    try {
      const r = await runSecurity({ cwd: ctx.cwd, target });
      ctx.out(`Security smoke test done: ${r.findings.length} finding(s). Run ${r.runId}. Report: ${r.report}`);
      ctx.out('This is a passive baseline scan, not a penetration test.');
      return 0;
    } catch (e) {
      if (e instanceof TargetRefused || e instanceof ToolMissing || e instanceof Error) {
        ctx.err(`kaas-qa security: ${e.message}`);
        return 1;
      }
      throw e;
    }
  },
});
