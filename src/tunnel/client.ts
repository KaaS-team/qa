/** The tunnel client: dials the relay, then answers forwarded requests from one local port. */
import { cleanHeaders, parseMsg } from './protocol.ts';
import type { ReqMsg } from './protocol.ts';

export interface TunnelOptions {
  /** ws:// or wss:// URL of the relay. */
  relay: string;
  token: string;
  /** Local port to expose. Only 127.0.0.1 is ever dialled. */
  port: number;
}

export interface TunnelHandle {
  id: string;
  /** Base URL a runner uses, with the tunnel path. */
  url: string;
  close(): void;
}

export function connectTunnel(opts: TunnelOptions): Promise<TunnelHandle> {
  const base = new URL(opts.relay);
  const wsUrl = new URL('/connect', base);
  wsUrl.searchParams.set('token', opts.token);
  const ws = new WebSocket(wsUrl.href);
  return new Promise((resolve, reject) => {
    ws.addEventListener('error', () => reject(new Error('could not reach the relay')));
    ws.addEventListener('close', () => reject(new Error('the relay closed the connection')));
    ws.addEventListener('message', async (ev) => {
      const msg = parseMsg(String(ev.data));
      if (!msg) return;
      if (msg.type === 'ready') {
        const http = new URL(base.href);
        http.protocol = base.protocol === 'wss:' ? 'https:' : 'http:';
        http.pathname = msg.path;
        resolve({ id: msg.id, url: http.href.replace(/\/$/, ''), close: () => ws.close() });
        return;
      }
      if (msg.type !== 'req') return;
      ws.send(JSON.stringify(await forward(msg, opts.port)));
    });
  });
}

async function forward(req: ReqMsg, port: number): Promise<unknown> {
  try {
    const hasBody = !['GET', 'HEAD'].includes(req.method.toUpperCase());
    const r = await fetch(`http://127.0.0.1:${port}${req.path.startsWith('/') ? req.path : `/${req.path}`}`, {
      method: req.method,
      headers: cleanHeaders(req.headers),
      body: hasBody ? Buffer.from(req.body, 'base64') : undefined,
      redirect: 'manual',
    });
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => {
      if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) headers[k] = v;
    });
    return { type: 'res', rid: req.rid, status: r.status, headers, body: Buffer.from(await r.arrayBuffer()).toString('base64') };
  } catch {
    return { type: 'err', rid: req.rid, message: 'local app did not answer' };
  }
}
