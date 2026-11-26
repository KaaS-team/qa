/** The relay: accepts one outbound WebSocket per tunnel and forwards runner HTTP requests through it. */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { cleanHeaders, parseMsg } from './protocol.ts';
import type { ResMsg } from './protocol.ts';
import { acceptKey, encodeFrame, MAX_MESSAGE, readFrames } from './ws.ts';

interface Tunnel {
  socket: Duplex;
  next: number;
  pending: Map<number, { resolve(r: ResMsg): void; reject(e: Error): void; timer: NodeJS.Timeout }>;
}

export interface RelayOptions {
  /** Shared secret for tunnel clients and for runners reaching a tunnel. */
  token: string;
  requestTimeoutMs?: number;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createRelay(opts: RelayOptions): Server {
  if (!opts.token) throw new Error('relay needs a token');
  const timeoutMs = opts.requestTimeoutMs ?? 30_000;
  const tunnels = new Map<string, Tunnel>();
  const bearer = (h: string | undefined) => (h ?? '').replace(/^Bearer\s+/i, '');

  const server = createServer((req, res) => {
    const m = /^\/t\/([a-f0-9]+)(\/.*)?$/.exec(req.url ?? '');
    const t = m ? tunnels.get(m[1] as string) : undefined;
    const given = bearer(req.headers.authorization) || new URL(req.url ?? '/', 'http://x').searchParams.get('token') || '';
    if (!m || !same(given, opts.token)) {
      res.writeHead(m ? 401 : 404).end();
      return;
    }
    if (!t) {
      res.writeHead(502).end('tunnel is not connected');
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_MESSAGE / 2) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      const rid = t.next++;
      const done = new Promise<ResMsg>((resolve, reject) => {
        const timer = setTimeout(() => {
          t.pending.delete(rid);
          reject(new Error('timeout'));
        }, timeoutMs);
        t.pending.set(rid, { resolve, reject, timer });
      });
      const path = (m[2] ?? '/').replace(/([?&])token=[^&]*&?/, '$1').replace(/[?&]$/, '');
      const headers = cleanHeaders(req.headers);
      delete headers.authorization;
      t.socket.write(
        encodeFrame(JSON.stringify({ type: 'req', rid, method: req.method, path, headers, body: Buffer.concat(chunks).toString('base64') }), false),
      );
      done.then(
        (r) => {
          res.writeHead(r.status, r.headers);
          res.end(Buffer.from(r.body, 'base64'));
        },
        (e: Error) => res.writeHead(e.message === 'timeout' ? 504 : 502).end('tunnel request failed'),
      );
    });
  });

  server.on('upgrade', (req, socket: Duplex) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const key = req.headers['sec-websocket-key'];
    const given = bearer(req.headers.authorization) || url.searchParams.get('token') || '';
    if (url.pathname !== '/connect' || typeof key !== 'string' || !same(given, opts.token)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
    const id = randomBytes(6).toString('hex');
    const t: Tunnel = { socket, next: 1, pending: new Map() };
    tunnels.set(id, t);
    socket.write(encodeFrame(JSON.stringify({ type: 'ready', id, path: `/t/${id}` }), false));
    readFrames(
      socket,
      (text) => {
        const msg = parseMsg(text);
        if (!msg || (msg.type !== 'res' && msg.type !== 'err')) return;
        const p = t.pending.get(msg.rid);
        if (!p) return;
        clearTimeout(p.timer);
        t.pending.delete(msg.rid);
        if (msg.type === 'res') p.resolve(msg);
        else p.reject(new Error('client error'));
      },
      () => {
        tunnels.delete(id);
        for (const p of t.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('closed'));
        }
      },
    );
  });
  return server;
}
