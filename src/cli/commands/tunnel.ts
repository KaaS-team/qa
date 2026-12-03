/** kaas-qa tunnel: expose a local app to a runner over an outbound connection. Owned by Q8. */
import { parseArgs } from 'node:util';
import { createRelay } from '../../tunnel/relay.ts';
import { connectTunnel } from '../../tunnel/client.ts';
import { defineCommand } from '../types.ts';

const USAGE = `usage: kaas-qa tunnel --port <n> --relay <ws-url> [--token <secret>]
       kaas-qa tunnel --serve-relay <port> [--token <secret>]

The token can also come from KAAS_TUNNEL_TOKEN.`;

export default defineCommand({
  name: 'tunnel',
  summary: 'Expose a local app to a runner through an outbound relay connection.',
  owner: 'Q8',
  usage: USAGE,
  mcpExempt: 'holds a long running connection open; an agent starts it through the shell',
  async run(ctx) {
    let v;
    try {
      v = parseArgs({
        args: ctx.argv,
        options: { port: { type: 'string' }, relay: { type: 'string' }, token: { type: 'string' }, 'serve-relay': { type: 'string' } },
      }).values;
    } catch {
      ctx.err(USAGE);
      return 1;
    }
    const token = v.token ?? process.env.KAAS_TUNNEL_TOKEN ?? '';
    if (!token) {
      ctx.err(`kaas-qa tunnel: a token is required.\n${USAGE}`);
      return 1;
    }
    if (v['serve-relay'] !== undefined) {
      const port = Number(v['serve-relay']);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        ctx.err(USAGE);
        return 1;
      }
      const server = createRelay({ token });
      await new Promise<void>((r) => server.listen(port, r));
      const addr = server.address();
      ctx.out(`relay listening on port ${typeof addr === 'object' && addr ? addr.port : port}`);
      return new Promise<number>((r) => process.once('SIGINT', () => server.close(() => r(0))));
    }
    const port = Number(v.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !v.relay) {
      ctx.err(USAGE);
      return 1;
    }
    try {
      const t = await connectTunnel({ relay: v.relay, token, port });
      ctx.out(`tunnel up: ${t.url}`);
      return new Promise<number>((r) =>
        process.once('SIGINT', () => {
          t.close();
          r(0);
        }),
      );
    } catch (e) {
      ctx.err(`kaas-qa tunnel: ${(e as Error).message}`);
      return 1;
    }
  },
});
