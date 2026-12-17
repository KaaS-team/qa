/** kaas-qa load: k6 load and performance tests from an OpenAPI spec or a flow. Owned by A08. */
import { runLoad, USAGE } from '../../load/index.ts';
import { defineCommand } from '../types.ts';

export default defineCommand({
  name: 'load',
  summary: 'Load test an OpenAPI spec or a flow with k6 and report broken thresholds.',
  owner: 'A08',
  usage: USAGE.join('\n'),
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE.join('\n'));
      return 0;
    }
    const r = await runLoad(ctx.argv, ctx.cwd);
    for (const line of r.lines) (r.code === 0 ? ctx.out : ctx.err)(line);
    return r.code;
  },
});
