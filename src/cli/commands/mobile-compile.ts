/** kaas-qa mobile-compile: compile a recorded mobile run to a Maestro flow. Owned by A04. */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

const mobile = () => import('../../mobile/compile.ts');

const USAGE = 'usage: kaas-qa mobile-compile <recording.json> [--out <dir>]\nWrites .maestro/<test>.yaml (tapOn, inputText, assertVisible, scroll) for `maestro test`.';

export default defineCommand({
  name: 'mobile-compile',
  summary: 'Compile a recorded mobile run to a Maestro flow.',
  owner: 'A04',
  usage: USAGE,
  async run(ctx) {
    let args;
    try {
      args = parseArgs({ args: ctx.argv, allowPositionals: true, options: { out: { type: 'string' } } });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    if (args.positionals.length !== 1) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const { compileMobileRecording } = await mobile();
      ctx.out(`wrote ${compileMobileRecording(resolve(ctx.cwd, args.positionals[0]!), { cwd: ctx.cwd, outDir: args.values.out })}`);
      return 0;
    } catch (e) {
      ctx.err((e as Error).message);
      return 1;
    }
  },
});
