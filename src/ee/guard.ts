/**
 * The route guard: every dashboard and MCP HTTP request is authenticated first, then authorized by
 * the RBAC authorizer for the action its route needs, and spend-starting calls reserve budget.
 * Denials are always audited; so are allowed writes and admin reads. A plain run.read allow is not,
 * since the log would then be mostly page views.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { deflateRawSync } from 'node:zlib';
import { ToolInputError } from '../mcp/types.ts';
import { AuditLog } from './audit.ts';
import { toOtlp } from './otlp.ts';
import { rbacAuthorizer, type Authorizer } from './authz.ts';
import { Budget, microsOf } from './budget.ts';
import { ContractError, REASON, type Action, type BudgetKey, type Decision, type Principal, type ReasonCode, type Resource } from './contract.ts';
import { IdentityStore } from './identity.ts';
import { DASHBOARD_ROUTES, SPEND_TOOLS, actionForTool, needFor, type RouteRule } from './routes.ts';
import type { OidcClient } from './sso/oidc.ts';
import type { SamlVerifier } from './sso/saml.ts';

export const SESSION_COOKIE = 'kaas_qa_session';

/** A refusal whose message is safe to show the caller. */
export class GuardDenied extends ToolInputError {
  readonly reason: ReasonCode;
  constructor(reason: ReasonCode, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface GuardOptions {
  identity: IdentityStore;
  audit: AuditLog;
  authorizer?: Authorizer;
  /** Team and repo this workspace belongs to, so team and repo role bindings cover its routes. */
  team?: string;
  repo?: string;
  budget?: Budget;
  /** Name of this factory instance, for factory-scoped budgets. */
  factory?: string;
  /** What one spend-starting call reserves, in dollars. Default 0.01. A run is refused when less than this is left. */
  runReserveUsd?: number;
  /** The SCIM handler, mounted at /scim/v2. It checks its own provisioning token. */
  scim?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  oidc?: OidcClient;
  saml?: SamlVerifier;
  /** SAML only: the IdP's SSO URL, for sign-in started here. */
  samlSsoUrl?: string;
  samlIssuer?: string;
  sessionTtlMs?: number;
  /** Add `Secure` to the session cookie. Turn on whenever the dashboard is served over https. */
  secureCookie?: boolean;
  now?: () => number;
}

interface Pending { verifier: string; nonce: string; expires: number }

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

async function formBody(req: IncomingMessage, limit = 1_000_000): Promise<URLSearchParams | undefined> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) return undefined;
    chunks.push(c as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

const text = (res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
};

export class EeGuard {
  readonly identity: IdentityStore;
  readonly audit: AuditLog;
  private readonly o: GuardOptions;
  private readonly authz: Authorizer;
  private readonly pending = new Map<string, Pending>();

  constructor(o: GuardOptions) {
    this.o = o;
    this.identity = o.identity;
    this.audit = o.audit;
    this.authz = o.authorizer ?? rbacAuthorizer;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private resource(): Resource {
    return { org: this.identity.org, ...(this.o.team ? { team: this.o.team } : {}), ...(this.o.repo ? { repo: this.o.repo } : {}) };
  }

  private resourceName(): string {
    const r = this.resource();
    return r.repo ?? (r.team ? `${r.org}/${r.team}` : r.org);
  }

  /** The principal behind a bearer token or session cookie, or undefined. Deprovisioned principals never pass. */
  async authenticate(req: IncomingMessage): Promise<Principal | undefined> {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const tries = [bearer && { kind: 'api_token' as const, value: bearer }, bearer && { kind: 'agent_token' as const, value: bearer }, (() => { const c = cookie(req, SESSION_COOKIE); return c ? { kind: 'api_token' as const, value: c } : undefined; })()];
    for (const t of tries) {
      if (!t) continue;
      try {
        return await this.identity.authenticate(t);
      } catch (e) {
        if (e instanceof ContractError && e.code === REASON.identityDeprovisioned) return undefined;
      }
    }
    return undefined;
  }

  /** Decides one action for a principal and audits it per the policy in the header. */
  decide(p: Principal, action: Action, extra: Record<string, string> = {}): Decision {
    const d = this.authz.can(p, action, this.resource());
    if (!d.allow || action !== 'run.read') {
      this.audit.record({ actor: p.id, action, resource: this.resourceName(), outcome: d.allow ? 'allow' : 'deny', reason: d.reason, data: extra });
    }
    return d;
  }

  private deny(res: ServerResponse, status: 401 | 403, body: string): void {
    text(res, status, body, status === 401 ? { 'www-authenticate': 'Bearer realm="kaas-qa"' } : {});
  }

  /** Spend keys one call counts against. */
  private keys(p: Principal, action: Action): BudgetKey[] {
    return [
      { scope: 'org', id: p.org },
      ...(p.teams ?? []).map((id) => ({ scope: 'team' as const, id })),
      ...(this.o.factory ? [{ scope: 'factory' as const, id: this.o.factory }] : []),
      ...(p.kind === 'bot' ? [{ scope: 'bot' as const, id: p.id }] : []),
      { scope: 'action', id: action },
    ];
  }

  /** Runs `work` holding a budget reservation. Refuses with budget.exceeded once the cap is spent. */
  async withBudget<T>(p: Principal, action: Action, work: () => Promise<T>, spentUsd?: (out: T) => number | undefined): Promise<T> {
    const budget = this.o.budget;
    if (!budget) return work();
    let held;
    try {
      held = budget.reserve(this.keys(p, action), microsOf(this.o.runReserveUsd ?? 0.01));
    } catch (e) {
      if (e instanceof ContractError && e.code === REASON.budgetExceeded) {
        this.audit.record({ actor: p.id, action, resource: this.resourceName(), outcome: 'deny', reason: REASON.budgetExceeded, data: { key: e.message.slice(REASON.budgetExceeded.length + 2) } });
        throw new GuardDenied(REASON.budgetExceeded, `The budget is spent (${e.message.slice(REASON.budgetExceeded.length + 2)}), so no new run can start.`);
      }
      throw e;
    }
    try {
      const out = await work();
      const actual = spentUsd?.(out);
      budget.commit(held.id, actual === undefined ? held.amount : microsOf(actual));
      return out;
    } catch (e) {
      budget.release(held.id);
      throw e;
    }
  }

  // Dashboard

  /**
   * Authenticates and authorizes a dashboard request. Returns true when the caller may proceed; when
   * it returns false the response is written. Sign-in routes are handled here and return false.
   */
  async dashboard(req: IncomingMessage, res: ServerResponse, rules: readonly RouteRule[] = DASHBOARD_ROUTES): Promise<boolean> {
    let path: string;
    try {
      path = new URL(req.url ?? '/', 'http://x.invalid').pathname;
    } catch {
      text(res, 400, 'Bad request.');
      return false;
    }
    const method = req.method ?? 'GET';
    const need = needFor(rules, method, path);
    if (path === '/scim/v2' || path.startsWith('/scim/v2/')) {
      // SCIM is authenticated by its own provisioning token; with none configured nothing answers.
      if (!this.o.scim || !(await this.o.scim(req, res))) this.deny(res, 401, 'Authentication required.');
      return false;
    }
    if (need === 'public') {
      await this.signIn(req, res, path);
      return false;
    }
    const p = await this.authenticate(req);
    if (!p) {
      this.audit.record({ actor: 'anonymous', action: 'auth.required', resource: this.resourceName(), outcome: 'deny', reason: REASON.identityUnauthenticated, data: { method, path: path.slice(0, 200) } });
      this.deny(res, 401, this.o.oidc || this.o.saml ? 'Sign in required. Go to /auth/login.' : 'Sign in required.');
      return false;
    }
    if (need === 'scim') {
      this.deny(res, 401, 'Authentication required.');
      return false;
    }
    if (need === 'authenticated') {
      if (path === '/auth/logout') await this.logout(req, res);
      return false;
    }
    const d = this.decide(p, need, { method });
    if (!d.allow) {
      this.deny(res, 403, `You do not have permission to do this (${d.reason}).`);
      return false;
    }
    if (need === 'audit.export') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(toOtlp(this.audit.all())));
      return false;
    }
    if (method === 'POST' && need === 'run.start' && /\/run$/.test(path) && this.o.budget) {
      // Hold budget until the response is done; a failed response releases it.
      try {
        const held = this.o.budget.reserve(this.keys(p, need), microsOf(this.o.runReserveUsd ?? 0.01));
        let settled = false;
        res.once('close', () => {
          if (settled) return;
          settled = true;
          if (res.statusCode < 400) this.o.budget?.commit(held.id, held.amount);
          else this.o.budget?.release(held.id);
        });
      } catch (e) {
        if (!(e instanceof ContractError && e.code === REASON.budgetExceeded)) throw e;
        this.audit.record({ actor: p.id, action: need, resource: this.resourceName(), outcome: 'deny', reason: REASON.budgetExceeded, data: { key: e.message.slice(REASON.budgetExceeded.length + 2) } });
        text(res, 402, 'The budget is spent, so no new run can start.');
        return false;
      }
    }
    return true;
  }

  // Sign-in

  private async signIn(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    try {
      if (path === '/auth/login') return await this.login(res);
      if (path === '/auth/callback') return await this.callback(req, res);
      if (path === '/auth/saml/acs') return await this.acs(req, res);
    } catch (e) {
      this.audit.record({ actor: 'anonymous', action: 'auth.login', resource: this.resourceName(), outcome: 'deny', reason: e instanceof ContractError ? e.code : REASON.identityUnauthenticated });
      text(res, 401, 'Sign-in failed.');
    }
  }

  private async login(res: ServerResponse): Promise<void> {
    const now = this.now();
    for (const [k, v] of this.pending) if (v.expires <= now) this.pending.delete(k);
    if (this.o.oidc) {
      const r = await this.o.oidc.authorizationRequest();
      this.pending.set(r.state, { verifier: r.codeVerifier, nonce: r.nonce, expires: now + 10 * 60_000 });
      return text(res, 302, '', { location: r.url });
    }
    if (this.o.saml && this.o.samlSsoUrl && this.o.samlIssuer) {
      const id = `_${randomBytes(16).toString('hex')}`;
      this.o.saml.expectResponseTo(id);
      const xml = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${new Date(now).toISOString()}" ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"><saml:Issuer>${this.o.samlIssuer.replace(/[&<>"]/g, '')}</saml:Issuer></samlp:AuthnRequest>`;
      const u = new URL(this.o.samlSsoUrl);
      u.searchParams.set('SAMLRequest', deflateRawSync(Buffer.from(xml)).toString('base64'));
      return text(res, 302, '', { location: u.toString() });
    }
    text(res, 404, 'Single sign-on is not configured.');
  }

  private async callback(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.o.oidc) return text(res, 404, 'Single sign-on is not configured.');
    const q = new URL(req.url ?? '/', 'http://x.invalid').searchParams;
    const state = q.get('state') ?? '';
    const pend = this.pending.get(state);
    this.pending.delete(state);
    const code = q.get('code');
    if (!pend || pend.expires <= this.now() || !code) throw new ContractError(REASON.identityUnauthenticated);
    const { idToken } = await this.o.oidc.exchange(code, { codeVerifier: pend.verifier, nonce: pend.nonce });
    const p = await this.identity.authenticate({ kind: 'oidc_id_token', value: idToken });
    this.startSession(res, p, 'oidc');
  }

  private async acs(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.o.saml) return text(res, 404, 'Single sign-on is not configured.');
    const form = await formBody(req);
    const response = form?.get('SAMLResponse');
    if (!response) throw new ContractError(REASON.identityUnauthenticated);
    const p = await this.identity.authenticate({ kind: 'saml_assertion', value: response });
    this.startSession(res, p, 'saml');
  }

  private startSession(res: ServerResponse, p: Principal, via: string): void {
    const ttl = this.o.sessionTtlMs ?? 8 * 3600_000;
    const token = this.identity.issueToken(p.id, 'api_token', ttl);
    this.audit.record({ actor: p.id, action: 'auth.login', resource: this.resourceName(), outcome: 'allow', reason: '', data: { via } });
    text(res, 302, '', { location: '/', 'set-cookie': `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(ttl / 1000)}${this.o.secureCookie ? '; Secure' : ''}` });
  }

  private async logout(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const c = cookie(req, SESSION_COOKIE);
    if (c) this.identity.revokeToken(c);
    text(res, 204, '', { 'set-cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` });
  }

  // MCP

  /** Authenticates an MCP HTTP request. Writes a 401 and returns undefined when it does not authenticate. */
  async mcpAuthenticate(req: IncomingMessage, res: ServerResponse): Promise<Principal | undefined> {
    const p = await this.authenticate(req);
    if (!p) {
      this.audit.record({ actor: 'anonymous', action: 'auth.required', resource: this.resourceName(), outcome: 'deny', reason: REASON.identityUnauthenticated, data: { method: req.method ?? '', path: (req.url ?? '').split('?')[0]?.slice(0, 200) ?? '' } });
      this.deny(res, 401, 'Authentication required.');
    }
    return p;
  }

  /** What the MCP protocol layer asks per session. */
  sessionGuard(p: Principal) {
    return {
      permits: (tool: { name: string; scope?: 'read' | 'write' }): boolean => this.authz.can(p, actionForTool(tool), this.resource()).allow,
      call: async <T>(tool: { name: string; scope?: 'read' | 'write' }, run: () => Promise<T>): Promise<T> => {
        const action = actionForTool(tool);
        const d = this.decide(p, action, { tool: tool.name });
        if (!d.allow) throw new GuardDenied(d.reason, `${tool.name} is not permitted for this principal (${d.reason}).`);
        return SPEND_TOOLS.has(tool.name) ? this.withBudget(p, action, run, (o) => { const c = (o as { cost_usd?: unknown } | null)?.cost_usd; return typeof c === 'number' ? c : undefined; }) : run();
      },
    };
  }
}

export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');
