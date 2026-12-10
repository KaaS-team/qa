/** kaas-qa dashboard: serve the local dashboard for runs and evidence. Owned by Q12. */
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { seedDemo, startDashboard } from '../../dashboard/index.ts';
import { eeGuard } from '../../ee-guard.ts';
import { defineCommand } from '../types.ts';

const HELP = `Usage: kaas-qa dashboard [--port 4410] [--host 127.0.0.1] [--root .] [--demo <dir>]

Serves the dashboard for the project in --root (default: the current folder).
With .kaas-qa/ee/config.json present, every route needs a signed-in principal and a role that allows it.
--demo <dir> writes a sample workspace to <dir> and serves it.`;

export default defineCommand({
  name: 'dashboard',
  summary: 'Serve the local dashboard for runs and evidence.',
  owner: 'Q12',
  usage: HELP,
  mcpExempt: 'serves a web UI for people; agents read the same data through the run and verdict tools',
  async run(ctx) {
    let values;
    try {
      ({ values } = parseArgs({
        args: ctx.argv,
        options: {
          port: { type: 'string', default: '4410' },
          host: { type: 'string', default: '127.0.0.1' },
          root: { type: 'string', default: '.' },
          demo: { type: 'string' },
          help: { type: 'boolean', short: 'h' },
        },
      }));
    } catch (e) {
      ctx.err(e instanceof Error ? e.message : String(e));
      ctx.err(HELP);
      return 1;
    }
    if (values.help) {
      ctx.out(HELP);
      return 0;
    }
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      ctx.err('--port must be a whole number from 0 to 65535.');
      return 1;
    }
    let root = resolve(ctx.cwd, values.root);
    if (values.demo) {
      root = resolve(ctx.cwd, values.demo);
      seedDemo(root);
    }
    let guard;
    try {
      guard = await eeGuard(root, ctx.err);
    } catch (e) {
      ctx.err(e instanceof Error ? e.message : String(e));
      return 1;
    }
    const server = await startDashboard({ root, port, host: values.host, log: ctx.err, guard });
    const addr = server.address();
    const shown = typeof addr === 'object' && addr ? addr.port : port;
    ctx.out(`Dashboard on http://${values.host}:${shown}/ . Press Ctrl+C to stop.`);
    await new Promise<void>((done) => {
      const stop = () => server.close(() => done());
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  },
});
