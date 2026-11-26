/** kaas-qa coverage: visual regression, API tests, accessibility, performance and persona matrix. Owned by Q10. */
import { runCoverage } from '../../coverage/cli.ts';
import { defineCommand } from '../types.ts';

export default defineCommand({
  name: 'coverage',
  summary: 'Visual diff, API tests from OpenAPI, and the persona matrix.',
  owner: 'Q10',
  async run(ctx) {
    const r = await runCoverage(ctx.argv, ctx.cwd);
    for (const line of r.lines) (r.code === 0 ? ctx.out : ctx.err)(line);
    return r.code;
  },
});
