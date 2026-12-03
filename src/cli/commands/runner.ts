/** kaas-qa runner: run jobs inside your own CI or network and send only results out. Owned by Q8. */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { httpSend, parseJob, pollOnce, runJob } from '../../tunnel/runner.ts';
import { loadCommands } from '../registry.ts';
import { defineCommand } from '../types.ts';

const USAGE = `usage: kaas-qa runner --results-url <url> (--job <file> | --poll-url <url> [--once]) [--token <secret>]

The runner never opens a listener. It reads a job, runs it here and posts the redacted result.
The token can also come from KAAS_RUNNER_TOKEN.`;

export default defineCommand({
  name: 'runner',
  summary: 'Run jobs inside your own CI or network and send only results out.',
  owner: 'Q8',
  usage: USAGE,
  mcpExempt: 'a long lived worker process that polls for jobs; an agent starts it through the shell',
  async run(ctx) {
    let v;
    try {
      v = parseArgs({
        args: ctx.argv,
        options: {
          job: { type: 'string' },
          'poll-url': { type: 'string' },
          'results-url': { type: 'string' },
          token: { type: 'string' },
          once: { type: 'boolean' },
          'interval-ms': { type: 'string' },
        },
      }).values;
    } catch {
      ctx.err(USAGE);
      return 1;
    }
    if (!v['results-url'] || (!v.job && !v['poll-url'])) {
      ctx.err(USAGE);
      return 1;
    }
    const token = v.token ?? process.env.KAAS_RUNNER_TOKEN ?? '';
    const commands = await loadCommands();
    const deps = {
      async execute(name: string, args: string[], out: (l: string) => void) {
        const c = commands.find((x) => x.name === name);
        if (!c) throw new Error('unknown command');
        return c.run({ argv: args, cwd: ctx.cwd, out, err: out });
      },
      send: httpSend(v['results-url'], token),
    };
    try {
      if (v.job) {
        const r = await runJob(parseJob(JSON.parse(readFileSync(v.job, 'utf8'))), deps);
        ctx.out(`job ${r.id} finished with exit code ${r.exit_code}`);
        return r.exit_code;
      }
      const interval = Number(v['interval-ms'] ?? 5000);
      let stop = false;
      process.once('SIGINT', () => (stop = true));
      let worst = 0;
      while (!stop) {
        const job = await pollOnce(v['poll-url'] as string, token);
        if (job) {
          const r = await runJob(job, deps);
          ctx.out(`job ${r.id} finished with exit code ${r.exit_code}`);
          worst = Math.max(worst, r.exit_code);
        } else if (v.once) break;
        if (v.once && job) break;
        if (!job) await new Promise((res) => setTimeout(res, interval));
      }
      return worst;
    } catch (e) {
      ctx.err(`kaas-qa runner: ${(e as Error).message}`);
      return 1;
    }
  },
});
