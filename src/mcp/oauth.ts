/**
 * OAuth 2.1 for the HTTP transport: protected resource and server metadata, dynamic client
 * registration, authorization code with PKCE (S256 only), refresh tokens. Tokens are random,
 * kept as hashes, and live in memory. The person who started the server approves each grant
 * with a one-time code printed on stderr, so no secret is stored in a file.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Scope } from './types.ts';

interface Client { id: string; redirectUris: string[]; name: string }
interface Code { clientId: string; redirectUri: string; challenge: string; scopes: Scope[]; expires: number }
interface Grant { clientId: string; scopes: Scope[]; expires: number }

const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
const rand = (n = 32) => randomBytes(n).toString('base64url');
const SCOPE_NAMES: Record<string, Scope> = { 'qa:read': 'read', 'qa:write': 'write' };

export interface OAuthOptions {
  /** Public base URL of this server, no trailing slash. */
  issuer: string;
  approvalCode?: string;
  now?: () => number;
  accessTtlMs?: number;
}

export class OAuthServer {
  readonly approvalCode: string;
  private readonly clients = new Map<string, Client>();
  private readonly codes = new Map<string, Code>();
  private readonly access = new Map<string, Grant>();
  private readonly refresh = new Map<string, Grant>();
  private readonly o: OAuthOptions;
  private readonly now: () => number;

  constructor(o: OAuthOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.approvalCode = o.approvalCode ?? rand(9);
  }

  /** Scopes of a valid bearer token, or undefined. */
  verify(header: string | undefined): ReadonlySet<Scope> | undefined {
    const m = /^Bearer (.+)$/.exec(header ?? '');
    const g = m ? this.access.get(sha(m[1]!)) : undefined;
    if (!g || g.expires < this.now()) return undefined;
    return new Set(g.scopes);
  }

  challengeHeader(): string {
    return `Bearer resource_metadata="${this.o.issuer}/.well-known/oauth-protected-resource", scope="qa:read"`;
  }

  /** Handles OAuth routes. Returns false when the path is not one of them. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', this.o.issuer);
    const p = url.pathname;
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    };
    if (p === '/.well-known/oauth-protected-resource') {
      json(200, { resource: `${this.o.issuer}/mcp`, authorization_servers: [this.o.issuer], scopes_supported: Object.keys(SCOPE_NAMES), bearer_methods_supported: ['header'] });
    } else if (p === '/.well-known/oauth-authorization-server') {
      json(200, {
        issuer: this.o.issuer,
        authorization_endpoint: `${this.o.issuer}/authorize`,
        token_endpoint: `${this.o.issuer}/token`,
        registration_endpoint: `${this.o.issuer}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: Object.keys(SCOPE_NAMES),
      });
    } else if (p === '/register' && req.method === 'POST') {
      await this.register(req, json);
    } else if (p === '/authorize') {
      await this.authorize(req, res, url);
    } else if (p === '/token' && req.method === 'POST') {
      await this.token(req, json);
    } else return false;
    return true;
  }

  private async register(req: IncomingMessage, json: (s: number, b: unknown) => void): Promise<void> {
    const body = await readBody(req);
    const uris = body['redirect_uris'];
    const ok = Array.isArray(uris) && uris.length > 0 && uris.every((u) => typeof u === 'string' && isAllowedRedirect(u));
    if (!ok) return json(400, { error: 'invalid_redirect_uri', error_description: 'Use https or a loopback http redirect URI.' });
    const c: Client = { id: rand(16), redirectUris: uris as string[], name: typeof body['client_name'] === 'string' ? body['client_name'].slice(0, 80) : 'MCP client' };
    this.clients.set(c.id, c);
    json(201, { client_id: c.id, redirect_uris: c.redirectUris, client_name: c.name, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  }

  private async authorize(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const q = req.method === 'POST' ? new URLSearchParams(await readText(req)) : url.searchParams;
    const client = this.clients.get(q.get('client_id') ?? '');
    const redirect = q.get('redirect_uri') ?? '';
    // An unknown client or redirect URI is never redirected to.
    if (!client || !client.redirectUris.includes(redirect)) return page(res, 400, 'Unknown client or redirect address.');
    const back = (params: Record<string, string>) => {
      const u = new URL(redirect);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      if (q.get('state')) u.searchParams.set('state', q.get('state')!);
      res.writeHead(302, { location: u.href }).end();
    };
    if (q.get('response_type') !== 'code') return back({ error: 'unsupported_response_type' });
    if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return back({ error: 'invalid_request', error_description: 'PKCE with S256 is required.' });
    const scopes = parseScopes(q.get('scope'));
    if (req.method !== 'POST') return page(res, 200, consent(client.name, scopes, q));
    if (q.get('decision') !== 'approve' || !safeEqual(q.get('approval_code') ?? '', this.approvalCode)) {
      return q.get('decision') === 'approve' ? page(res, 403, consent(client.name, scopes, q, 'That code is not right.')) : back({ error: 'access_denied' });
    }
    const code = rand();
    this.codes.set(sha(code), { clientId: client.id, redirectUri: redirect, challenge: q.get('code_challenge')!, scopes, expires: this.now() + 60_000 });
    back({ code });
  }

  private async token(req: IncomingMessage, json: (s: number, b: unknown) => void): Promise<void> {
    const f = new URLSearchParams(await readText(req));
    const err = (error: string) => json(400, { error });
    const issue = (clientId: string, scopes: Scope[]) => {
      const a = rand();
      const r = rand();
      const ttl = this.o.accessTtlMs ?? 3_600_000;
      this.access.set(sha(a), { clientId, scopes, expires: this.now() + ttl });
      this.refresh.set(sha(r), { clientId, scopes, expires: this.now() + 30 * 86_400_000 });
      json(200, { access_token: a, token_type: 'Bearer', expires_in: Math.floor(ttl / 1000), refresh_token: r, scope: scopes.map((s) => `qa:${s}`).join(' ') });
    };
    if (f.get('grant_type') === 'authorization_code') {
      const key = sha(f.get('code') ?? '');
      const c = this.codes.get(key);
      this.codes.delete(key); // one use
      if (!c || c.expires < this.now() || c.clientId !== f.get('client_id') || c.redirectUri !== f.get('redirect_uri')) return err('invalid_grant');
      if (sha(f.get('code_verifier') ?? '') !== c.challenge) return err('invalid_grant');
      return issue(c.clientId, c.scopes);
    }
    if (f.get('grant_type') === 'refresh_token') {
      const key = sha(f.get('refresh_token') ?? '');
      const g = this.refresh.get(key);
      this.refresh.delete(key); // rotate
      if (!g || g.expires < this.now() || g.clientId !== f.get('client_id')) return err('invalid_grant');
      return issue(g.clientId, g.scopes);
    }
    err('unsupported_grant_type');
  }
}

/** Unknown or empty scope means read only. Write is granted only when asked for by name. */
function parseScopes(raw: string | null): Scope[] {
  const out = new Set<Scope>(['read']);
  for (const s of (raw ?? '').split(/\s+/)) if (SCOPE_NAMES[s]) out.add(SCOPE_NAMES[s]!);
  return [...out];
}

function isAllowedRedirect(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    return x.protocol === 'https:' || (x.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(x.hostname));
  } catch {
    return false;
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readText(req: IncomingMessage): Promise<string> {
  let n = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > 1_000_000) throw new Error('Request body too large.');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const v: unknown = JSON.parse(await readText(req));
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function consent(name: string, scopes: Scope[], q: URLSearchParams, error = ''): string {
  const hidden = ['client_id', 'redirect_uri', 'response_type', 'state', 'code_challenge', 'code_challenge_method', 'scope']
    .map((k) => `<input type="hidden" name="${k}" value="${esc(q.get(k) ?? '')}">`).join('');
  return `<h1>Connect ${esc(name)} to kaas-qa</h1><p>This app asks for ${scopes.includes('write') ? 'read and write' : 'read only'} access to your runs, cases and evidence. It cannot delete anything.</p>${error ? `<p>${esc(error)}</p>` : ''}<form method="post">${hidden}<label>Approval code from the terminal <input name="approval_code" autocomplete="off" autofocus></label><button name="decision" value="approve">Approve</button><button name="decision" value="deny">Deny</button></form>`;
}

function page(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }).end(`<!doctype html><meta charset="utf-8"><title>kaas-qa</title>${body}`);
}
