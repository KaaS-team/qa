/** kaas-qa heal: list the locator heals a run proposed, and apply the ones you accept. Owned by Q4. */
import { parseArgs } from 'node:util';
import { applyHeals, listHeals } from '../ops/heal.ts';
import { defineCommand } from '../types.ts';

const USAGE = 'usage: kaas-qa heal [--apply [<test-id>...]]';

export default defineCommand({
  name: 'heal',
  summary: 'Repair specs whose selectors or steps drifted: list proposed heals, apply the ones you accept.',
  owner: 'Q4',
  usage: USAGE,
  async run(ctx) {
    let args;
    try {
      args = parseArgs({ args: ctx.argv, allowPositionals: true, options: { apply: { type: 'boolean' } } });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    if (!args.values.apply && args.positionals.length > 0) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      if (!args.values.apply) {
        const pending = listHeals(ctx.cwd);
        if (pending.length === 0) ctx.out('No heals are waiting. A run proposes one when a recorded locator stops matching.');
        for (const h of pending) ctx.out(`${h.testId}: ${h.files.join(', ')}. ${h.reason} Review ${h.patch}`);
        return 0;
      }
      const r = applyHeals(ctx.cwd, args.positionals);
      for (const id of r.applied) ctx.out(`applied ${id}`);
      for (const id of r.already) ctx.out(`already ${id} (the spec has it)`);
      for (const f of r.failed) ctx.err(`failed  ${f.testId}: ${f.message}`);
      if (r.applied.length + r.already.length + r.failed.length === 0) ctx.out('No heals are waiting.');
      return r.failed.length === 0 ? 0 : 1;
    } catch (e) {
      ctx.err(`kaas-qa heal: ${(e as Error).message}`);
      return 1;
    }
  },
});
