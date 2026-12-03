/** kaas-qa file-bug: file a bug to Jira or Linear, once per fingerprint. Owned by Q6. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineCommand } from '../types.ts';
import { fileBugFromInput } from '../../integrations/file-bug.ts';
import { planIssue, renderPlan } from '../../tracker/index.ts';

export default defineCommand({
  name: 'file-bug',
  summary: 'File a bug to Jira or Linear from a JSON input file, skipping duplicates. --dry-run prints it instead.',
  owner: 'Q6',
  async run(ctx) {
    const dryRun = ctx.argv.includes('--dry-run');
    const rest = ctx.argv.filter((a) => a !== '--dry-run');
    const path = rest[0];
    if (!path || path.startsWith('-')) {
      ctx.err('usage: kaas-qa file-bug <input.json> [--dry-run]');
      return 1;
    }
    try {
      const input = JSON.parse(readFileSync(resolve(ctx.cwd, path), 'utf8')) as unknown;
      if (dryRun) {
        ctx.out(renderPlan(planIssue(input)));
        return 0;
      }
      const filed = await fileBugFromInput(input);
      ctx.out(`${filed.duplicate ? 'Already filed' : 'Filed'} ${filed.id} ${filed.url}`);
      return 0;
    } catch (e) {
      ctx.err(`kaas-qa file-bug: ${e instanceof Error ? e.message : 'failed'}`);
      return 1;
    }
  },
});
