/** MCP transports. stdio is local and trusted. HTTP needs an OAuth bearer token. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import type { EeGuard } from '../ee/guard.ts';
import { OAuthServer } from './oauth.ts';
import { handleMessage, type Rpc, type Session } from './protocol.ts';
import type { Scope } from './types.ts';

export function scopesFor(level: 'read' | 'write'): Set<Scope> {
  return new Set<Scope>(level === 'read' ? ['read'] : ['read', 'write']);
}

/** One JSON message per line on stdin, one reply per line on stdout. Resolves when stdin closes. */
export async function serveStdio(opts: { scope: 'read' | 'write'; input?: NodeJS.ReadableStream; output?: { write(s: string): unknown }; log?: (l: string) => void }): Promise<void> {
  const session: Session = { scopes: scopesFor(opts.scope), log: opts.log ?? ((l) => process.stderr.write(`${l}\n`)) };
  const out = opts.output ?? process.stdout;
  const pending: Promise<void>[] = [];
  const rl = createInterface({ input: opts.input ?? process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    pending.push(
      (async () => {
        let msg: Rpc;
        try {
          msg = JSON.parse(line) as Rpc;
        } catch {
          out.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } }) + '\n');
          return;
        }
        const r = await handleMessage(msg, session);
        if (r) out.write(JSON.stringify(r) + '\n');
      })(),
    );
  });
  await new Promise<void>((done) => rl.once('close', done));
  await Promise.all(pending);
}

export interface HttpOptions {
  port: number;
  host?: string;
  issuer?: string;
  approvalCode?: string;
  log?: (l: string) => void;
  /** Enterprise guard: every request needs a principal, and the OAuth routes are off. */
  guard?: EeGuard;
}

/** Streamable HTTP, JSON replies only, at /mcp. Every call needs a bearer token from the OAuth routes. */
export async function serveHttp(o: HttpOptions): Promise<{ server: Server; oauth: OAuthServer; url: string }> {
  const log = o.log ?? ((l) => process.stderr.write(`${l}\n`));
  let oauth!: OAuthServer;
  const server = createServer(async (req, res) => {
    try {
      // With the enterprise guard on, authentication comes first for every path, so nothing answers an anonymous caller.
      const principal = o.guard ? await o.guard.mcpAuthenticate(req, res) : undefined;
      if (o.guard && !principal) return;
      if (!o.guard && (await oauth.handle(req, res))) return;
      if (new URL(req.url ?? '/', 'http://x').pathname !== '/mcp') return void res.writeHead(404).end();
      const scopes = o.guard ? scopesFor('write') : oauth.verify(req.headers.authorization);
      if (!scopes) return void res.writeHead(401, { 'www-authenticate': oauth.challengeHeader() }).end();
      if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const c of req) {
        n += (c as Buffer).length;
        if (n > 1_000_000) return void res.writeHead(413).end();
        chunks.push(c as Buffer);
      }
      let body: Rpc | Rpc[];
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Rpc | Rpc[];
      } catch {
        return void res.writeHead(400).end();
      }
      const session: Session = { scopes, log, ...(o.guard && principal ? { guard: o.guard.sessionGuard(principal) } : {}) };
      const results = (await Promise.all((Array.isArray(body) ? body : [body]).map((m) => handleMessage(m, session)))).filter(Boolean);
      if (results.length === 0) return void res.writeHead(202).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(Array.isArray(body) ? results : results[0]));
    } catch (e) {
      log(`http error: ${(e as Error).stack ?? String(e)}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise<void>((ok) => server.listen(o.port, o.host ?? '127.0.0.1', ok));
  const url = o.issuer ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  oauth = new OAuthServer({ issuer: url, approvalCode: o.approvalCode });
  return { server, oauth, url };
}
