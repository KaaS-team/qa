/** kaas-qa nightly: the nightly plan, then a digest of new findings. Owned by A14. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

const nightly = () => import('../../nightly/index.ts');

const USAGE = `usage: kaas-qa nightly [--skip <step>]... [--only <step>]... [--timeout <seconds>] [--json]
Runs regression, recrawl, then each mode in the "nightly" block of kaas-qa.config.json. Each step is time-boxed and
one failed step never stops the rest. Writes .kaas-qa/nightly/<date>.json with the findings new since last night.`;

export default defineCommand({
  name: 'nightly',
  summary: 'Run the nightly plan and write a digest of new findings.',
  owner: 'A14',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE);
      return 0;
    }
    let values;
    try {
      ({ values } = parseArgs({
        args: ctx.argv,
        options: { skip: { type: 'string', multiple: true }, only: { type: 'string', multiple: true }, timeout: { type: 'string' }, json: { type: 'boolean' } },
        strict: true,
      }));
    } catch (e) {
      ctx.err(`kaas-qa nightly: ${(e as Error).message}`);
      ctx.err(USAGE);
      return 1;
    }
    const timeout = values.timeout === undefined ? undefined : Number(values.timeout);
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0)) {
      ctx.err('kaas-qa nightly: --timeout must be a number of seconds above 0');
      return 1;
    }
    const { runNightly, defaultSteps, loadNightlyConfig } = await nightly();
    const cfg = loadNightlyConfig(ctx.cwd);
    const steps = defaultSteps(ctx.cwd, timeout ? { ...cfg, timeout_s: timeout } : cfg, values.skip, values.only);
    const { digest, path } = await runNightly({ cwd: ctx.cwd, steps });
    if (values.json) ctx.out(JSON.stringify(digest, null, 2));
    else {
      for (const s of digest.steps) ctx.out(`${s.status.padEnd(8)} ${s.name}${s.note ? `  (${s.note})` : ''}`);
      ctx.out(`${digest.new_findings.length} new findings. Digest: ${path}`);
    }
    return digest.ok ? 0 : 1;
  },
});
