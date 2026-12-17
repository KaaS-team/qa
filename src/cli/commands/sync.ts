/** kaas-qa sync: findings to issues, and two-way sync with Jira and Linear. Owned by A16. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';
import { runSync } from '../../tracker/index.ts';

const USAGE = `usage: kaas-qa sync [--config <file>] [--resolve-after <n>] [--dry-run] [--json]
Turns findings into issues, one per fingerprint. A finding not seen for n runs in a row resolves (default 3).
With --config, pulls state from the tracker (a ticket closed there resolves here) and files new issues there.
config: {"tracker": "jira", "site": "...", "project": "...", "email": "...", "tokenFile": "<path>"} or {"tracker": "linear", "teamId": "...", "tokenFile": "<path>"}
--dry-run changes nothing and calls no tracker.`;

export default defineCommand({
  name: 'sync',
  summary: 'Turn findings into issues and sync them with Jira or Linear, both ways.',
  owner: 'A16',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE);
      return 0;
    }
    try {
      const { values } = parseArgs({
        args: ctx.argv,
        options: { config: { type: 'string' }, 'resolve-after': { type: 'string' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' } },
      });
      const after = values['resolve-after'] === undefined ? undefined : Number(values['resolve-after']);
      if (after !== undefined && (!Number.isInteger(after) || after < 1)) throw new Error('--resolve-after must be a whole number of at least 1');
      const r = await runSync(ctx.cwd, { config: values.config, resolveAfter: after, dryRun: values['dry-run'] });
      if (values.json) ctx.out(JSON.stringify(r, null, 2));
      else {
        ctx.out(`Issues: ${r.open} open, ${r.resolved} resolved, ${r.ignored} ignored. Runs ingested: ${r.ingested.length}.`);
        for (const p of r.pushed) ctx.out(`${p.duplicate ? 'Linked' : 'Filed'} ${p.id} ${p.url}`);
        for (const f of r.pulled) ctx.out(`Resolved from tracker: ${f}`);
      }
      for (const e of r.errors) ctx.err(`kaas-qa sync: ${e}`);
      return r.errors.length ? 1 : 0;
    } catch (e) {
      ctx.err(`kaas-qa sync: ${e instanceof Error ? e.message : 'failed'}`);
      return 1;
    }
  },
});
