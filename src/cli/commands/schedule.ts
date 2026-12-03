/**
 * kaas-qa schedule: run stored schedules. `tick` is the cron entry point, `watch` ticks every minute.
 * A monitor plans a tracker issue on its first failure; `--file-issues` files it. Owned by WQ4, alerts by Q6.
 */
import { defineCommand } from '../types.ts';

// Top level on purpose: tsc 5.9 does not rewrite `.ts` in an `import()` inside an object-literal
// method, so the built bin could not find the module (test/built-bin.test.ts).
const scheduler = () => import('../../schedule/index.ts');

const USAGE = 'usage: kaas-qa schedule tick | watch [--file-issues] | list';

export default defineCommand({
  name: 'schedule',
  summary: 'Run stored schedules: tick once from cron, or watch and tick every minute. Monitors alert on their first failure.',
  owner: 'WQ4',
  usage: USAGE,
  mcpExempt: 'runs on a timer from cron or a long lived process; agents read the runs it makes through the runs tools',
  async run(ctx) {
    const file = ctx.argv.includes('--file-issues');
    const argv = ctx.argv.filter((a) => a !== '--file-issues');
    const sub = argv[0];
    if (argv.length !== 1 || !['tick', 'watch', 'list'].includes(sub ?? '') || (file && sub === 'list')) {
      ctx.err(USAGE);
      return 2;
    }
    const { loadSchedules, runnerFire, tick, trackerAlert, watch } = await scheduler();
    if (sub === 'list') {
      const all = loadSchedules(ctx.cwd);
      if (!all.length) ctx.out('No schedules.');
      for (const s of all) ctx.out(`${s.enabled ? 'on ' : 'off'} ${s.id.padEnd(16)} ${s.cron.padEnd(16)} ${s.target_url}`);
      return 0;
    }
    const report = (fired: { schedule: string; run?: string; ok: boolean; error?: string; alert?: string }[]) => {
      for (const f of fired) {
        if (f.error) ctx.err(`${f.schedule}: ${f.error}`);
        else ctx.out(`${f.ok ? 'passed' : 'failed'} ${f.schedule} ${f.run}`);
        if (f.alert) ctx.out(`${f.schedule}: ${f.alert}`);
      }
    };
    const fire = runnerFire(ctx.cwd);
    const alert = trackerAlert(ctx.cwd, { file });
    if (sub === 'tick') {
      const fired = await tick({ root: ctx.cwd, now: new Date(), fire, alert });
      report(fired);
      return fired.every((f) => f.ok) ? 0 : 1;
    }
    const stop = new AbortController();
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    ctx.out('Watching schedules. Ctrl+C to stop.');
    await watch({ root: ctx.cwd, fire, alert, signal: stop.signal, onTick: report });
    return 0;
  },
});
