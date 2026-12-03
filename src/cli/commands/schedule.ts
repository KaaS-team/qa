/** kaas-qa schedule: run stored schedules. `tick` is the cron entry point, `watch` ticks every minute. Owned by WQ4. */
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const scheduler = () => import('../../schedule/index.ts');

const USAGE = 'usage: kaas-qa schedule tick | watch | list';

export default defineCommand({
  name: 'schedule',
  summary: 'Run stored schedules: tick once from cron, or watch and tick every minute.',
  owner: 'WQ4',
  mcpExempt: 'runs on a timer from cron or a long lived process; agents read the runs it makes through the runs tools',
  async run(ctx) {
    const sub = ctx.argv[0];
    if (ctx.argv.length !== 1 || !['tick', 'watch', 'list'].includes(sub ?? '')) {
      ctx.err(USAGE);
      return 2;
    }
    const { loadSchedules, runnerFire, tick, watch } = await scheduler();
    if (sub === 'list') {
      const all = loadSchedules(ctx.cwd);
      if (!all.length) ctx.out('No schedules.');
      for (const s of all) ctx.out(`${s.enabled ? 'on ' : 'off'} ${s.id.padEnd(16)} ${s.cron.padEnd(16)} ${s.target_url}`);
      return 0;
    }
    const report = (fired: { schedule: string; run?: string; ok: boolean; error?: string }[]) => {
      for (const f of fired) {
        if (f.error) ctx.err(`${f.schedule}: ${f.error}`);
        else ctx.out(`${f.ok ? 'passed' : 'failed'} ${f.schedule} ${f.run}`);
      }
    };
    const fire = runnerFire(ctx.cwd);
    if (sub === 'tick') {
      const fired = await tick({ root: ctx.cwd, now: new Date(), fire });
      report(fired);
      return fired.every((f) => f.ok) ? 0 : 1;
    }
    const stop = new AbortController();
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    ctx.out('Watching schedules. Ctrl+C to stop.');
    await watch({ root: ctx.cwd, fire, signal: stop.signal, onTick: report });
    return 0;
  },
});
