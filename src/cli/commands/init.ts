/** kaas-qa init: add kaas-qa config, a first plain-English test and the chosen industry packs to this repo. Owned by Q1. */
import { parseArgs } from 'node:util';
import { init, packNames } from '../ops/init.ts';
import { defineCommand } from '../types.ts';

const USAGE = 'usage: kaas-qa init [--pack <name>|all]... [--force]';

export default defineCommand({
  name: 'init',
  summary: 'Add kaas-qa config, a first plain-English test and industry packs to this repo.',
  owner: 'Q1',
  usage: USAGE,
  mcpExempt: 'scaffolds files in the local repo; an agent runs it once through the shell',
  async run(ctx) {
    let args;
    try {
      args = parseArgs({ args: ctx.argv, options: { pack: { type: 'string', multiple: true }, force: { type: 'boolean' } } });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    try {
      const r = init({ cwd: ctx.cwd, packs: args.values.pack ?? [], force: args.values.force });
      for (const f of r.written) ctx.out(`wrote ${f}`);
      for (const f of r.kept) ctx.out(`kept  ${f} (exists; --force overwrites)`);
      if (!args.values.pack) ctx.out(`Add an industry pack with --pack: ${packNames().join(', ')} or all.`);
      return 0;
    } catch (e) {
      ctx.err(`kaas-qa init: ${(e as Error).message}`);
      return 1;
    }
  },
});
