/**
 * Identity: who a caller is. Principals come from SCIM provisioning, from registerPrincipal (bots and
 * services) and from the tokens issued to them. It answers identity only; permission is authz.ts.
 *
 * A deprovisioned principal never authenticates again, even with a credential issued before.
 * Reactivation is refused: provision a new principal instead.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ContractError, REASON, type Credential, type Principal, type ReasonCode, type RoleBinding } from './contract.ts';

export interface ScimUser {
  scimId: string;
  principalId: string;
  userName: string;
  externalId?: string;
  displayName?: string;
  emails: string[];
  active: boolean;
  created: string;
  lastModified: string;
}
export interface ScimGroup { id: string; displayName: string; externalId?: string; members: string[]; created: string; lastModified: string }

/** What membership in an IdP group grants. Groups not named here grant nothing. */
export interface GroupMapping { roles: RoleBinding[]; teams?: string[] }

export interface IdentityOptions {
  org: string;
  /** IdP group display name to the roles and teams it grants. */
  groupMap?: Record<string, GroupMapping>;
  /** Folder for scim.json and principals.json. Omit for memory only. */
  dir?: string;
  now?: () => Date;
  /** Verifies an OIDC ID token and returns its claims. Throws when it does not verify. */
  verifyOidc?: (idToken: string) => Promise<{ sub: string; email?: string; preferred_username?: string }>;
  /** Verifies a base64 SAML response and returns the asserted subject. Throws when it does not verify. */
  verifySaml?: (response: string) => Promise<{ nameId: string; attributes: Record<string, string[]> }>;
}

interface TokenRecord { principalId: string; kind: 'api_token' | 'agent_token'; expires?: number }
interface State { users: ScimUser[]; groups: ScimGroup[]; principals: Principal[]; tokens: Record<string, TokenRecord> }

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
const fail = (code: ReasonCode, detail?: string) => new ContractError(code, detail);

export class IdentityStore {
  readonly org: string;
  private readonly users = new Map<string, ScimUser>();
  private readonly groups = new Map<string, ScimGroup>();
  /** Principals not backed by a SCIM user: bots and services. */
  private readonly extra = new Map<string, Principal>();
  private readonly disabled = new Set<string>();
  private readonly tokens = new Map<string, TokenRecord>();
  private readonly o: IdentityOptions;
  private readonly now: () => Date;

  constructor(o: IdentityOptions) {
    this.o = o;
    this.org = o.org;
    this.now = o.now ?? (() => new Date());
    for (const [name, m] of Object.entries(o.groupMap ?? {})) {
      for (const b of m.roles) if (b.scope.kind === 'org' && b.scope.id !== o.org) throw new Error(`group "${name}" maps an org-scope role of another org`);
    }
    const file = this.file('scim.json');
    if (file && existsSync(file)) {
      const s = JSON.parse(readFileSync(file, 'utf8')) as State;
      for (const u of s.users) this.users.set(u.scimId, u);
      for (const g of s.groups) this.groups.set(g.id, g);
      for (const p of s.principals) {
        this.extra.set(p.id, p);
        if (p.disabled) this.disabled.add(p.id);
      }
      for (const [h, t] of Object.entries(s.tokens)) this.tokens.set(h, t);
      for (const u of s.users) if (!u.active) this.disabled.add(u.principalId);
    }
  }

  private file(name: string): string | undefined {
    return this.o.dir ? join(this.o.dir, name) : undefined;
  }

  private save(): void {
    if (!this.o.dir) return;
    mkdirSync(this.o.dir, { recursive: true });
    const state: State = { users: [...this.users.values()], groups: [...this.groups.values()], principals: [...this.extra.values()].map((p) => ({ ...p, disabled: this.disabled.has(p.id) || undefined })), tokens: Object.fromEntries(this.tokens) };
    const write = (path: string, v: unknown) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, `${JSON.stringify(v, null, 2)}\n`, { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    };
    write(join(this.o.dir, 'scim.json'), state);
    // The shape the dashboard admin pages read: Principal[] with an optional display name.
    write(join(this.o.dir, 'principals.json'), this.principals().map((p) => ({ ...p, name: this.nameOf(p.id) })));
  }

  private nameOf(principalId: string): string | undefined {
    for (const u of this.users.values()) if (u.principalId === principalId) return u.displayName ?? u.userName;
    return undefined;
  }

  // Principals

  private buildUser(u: ScimUser): Principal {
    const roles: RoleBinding[] = [];
    const teams = new Set<string>();
    for (const g of this.groups.values()) {
      if (!g.members.includes(u.scimId)) continue;
      const m = this.o.groupMap?.[g.displayName];
      if (!m) continue;
      for (const b of m.roles) if (!roles.some((r) => r.role === b.role && r.scope.kind === b.scope.kind && r.scope.id === b.scope.id)) roles.push({ role: b.role, scope: { ...b.scope } });
      for (const t of m.teams ?? []) teams.add(t);
    }
    return { id: u.principalId, kind: 'user', org: this.org, ...(teams.size ? { teams: [...teams].sort() } : {}), ...(roles.length ? { roles } : {}), ...(!u.active || this.disabled.has(u.principalId) ? { disabled: true } : {}) };
  }

  principals(): Principal[] {
    return [...[...this.users.values()].map((u) => this.buildUser(u)), ...[...this.extra.values()].map((p) => ({ ...p, ...(this.disabled.has(p.id) ? { disabled: true } : {}) }))];
  }

  principal(id: string): Principal | undefined {
    return this.principals().find((p) => p.id === id);
  }

  /** Adds a bot or service principal that SCIM does not manage. */
  registerPrincipal(p: Omit<Principal, 'org' | 'disabled'>): Principal {
    if (p.kind === 'user') throw new Error('users come from SCIM');
    if (this.principal(p.id)) throw new Error(`principal ${p.id} exists`);
    const full: Principal = { ...p, org: this.org };
    this.extra.set(p.id, full);
    this.save();
    return { ...full };
  }

  // SCIM users

  listUsers(): ScimUser[] {
    return [...this.users.values()].map((u) => ({ ...u, emails: [...u.emails] }));
  }

  getUser(scimId: string): ScimUser | undefined {
    const u = this.users.get(scimId);
    return u ? { ...u, emails: [...u.emails] } : undefined;
  }

  /** userName is unique among active users, compared case-insensitively. */
  findActiveByUserName(userName: string): ScimUser | undefined {
    return this.listUsers().find((u) => u.active && !this.disabled.has(u.principalId) && u.userName.toLowerCase() === userName.toLowerCase());
  }

  createUser(i: { userName: string; externalId?: string; displayName?: string; emails?: string[]; active?: boolean }): ScimUser {
    if (this.findActiveByUserName(i.userName)) throw new ScimConflict(`userName ${i.userName} is taken`);
    const at = this.now().toISOString();
    const u: ScimUser = { scimId: randomUUID(), principalId: `u-${randomBytes(8).toString('hex')}`, userName: i.userName, externalId: i.externalId, displayName: i.displayName, emails: i.emails ?? [], active: i.active ?? true, created: at, lastModified: at };
    if (!u.active) this.disabled.add(u.principalId);
    this.users.set(u.scimId, u);
    this.save();
    return { ...u };
  }

  /** Changes profile fields. `active: true` on a deprovisioned user is refused. */
  updateUser(scimId: string, ch: Partial<Pick<ScimUser, 'userName' | 'externalId' | 'displayName' | 'emails' | 'active'>>): ScimUser {
    const u = this.users.get(scimId);
    if (!u) throw fail(REASON.identityNotFound, scimId);
    if (ch.userName !== undefined && ch.userName.toLowerCase() !== u.userName.toLowerCase()) {
      const other = this.findActiveByUserName(ch.userName);
      if (other && other.scimId !== scimId) throw new ScimConflict(`userName ${ch.userName} is taken`);
    }
    if (ch.active === true && this.disabled.has(u.principalId)) throw new ScimConflict('a deprovisioned user cannot be reactivated; provision a new user');
    if (ch.userName !== undefined) u.userName = ch.userName;
    if (ch.externalId !== undefined) u.externalId = ch.externalId;
    if (ch.displayName !== undefined) u.displayName = ch.displayName;
    if (ch.emails !== undefined) u.emails = ch.emails;
    u.lastModified = this.now().toISOString();
    if (ch.active === false) this.deprovisionUser(u);
    this.save();
    return { ...u };
  }

  private deprovisionUser(u: ScimUser): void {
    u.active = false;
    u.lastModified = this.now().toISOString();
    this.disabled.add(u.principalId);
  }

  // Groups

  listGroups(): ScimGroup[] {
    return [...this.groups.values()].map((g) => ({ ...g, members: [...g.members] }));
  }

  getGroup(id: string): ScimGroup | undefined {
    const g = this.groups.get(id);
    return g ? { ...g, members: [...g.members] } : undefined;
  }

  groupsOf(scimId: string): ScimGroup[] {
    return this.listGroups().filter((g) => g.members.includes(scimId));
  }

  createGroup(i: { displayName: string; externalId?: string; members?: string[] }): ScimGroup {
    if (this.listGroups().some((g) => g.displayName === i.displayName)) throw new ScimConflict(`group ${i.displayName} exists`);
    const at = this.now().toISOString();
    const g: ScimGroup = { id: randomUUID(), displayName: i.displayName, externalId: i.externalId, members: this.knownMembers(i.members ?? []), created: at, lastModified: at };
    this.groups.set(g.id, g);
    this.save();
    return { ...g };
  }

  private knownMembers(ids: string[]): string[] {
    const bad = ids.find((m) => !this.users.has(m));
    if (bad) throw new ScimInvalid(`member ${bad} is not a known user`);
    return [...new Set(ids)];
  }

  updateGroup(id: string, ch: { displayName?: string; externalId?: string; members?: string[]; addMembers?: string[]; removeMembers?: string[] }): ScimGroup {
    const g = this.groups.get(id);
    if (!g) throw fail(REASON.identityNotFound, id);
    if (ch.displayName !== undefined && ch.displayName !== g.displayName) {
      if (this.listGroups().some((o) => o.id !== id && o.displayName === ch.displayName)) throw new ScimConflict(`group ${ch.displayName} exists`);
      g.displayName = ch.displayName;
    }
    if (ch.externalId !== undefined) g.externalId = ch.externalId;
    if (ch.members) g.members = this.knownMembers(ch.members);
    if (ch.addMembers) g.members = [...new Set([...g.members, ...this.knownMembers(ch.addMembers)])];
    if (ch.removeMembers) g.members = g.members.filter((m) => !ch.removeMembers?.includes(m));
    g.lastModified = this.now().toISOString();
    this.save();
    return { ...g, members: [...g.members] };
  }

  deleteGroup(id: string): void {
    if (!this.groups.delete(id)) throw fail(REASON.identityNotFound, id);
    this.save();
  }

  // Identity

  /** Resolves a credential to its principal. Errors carry the contract's reason codes and never the credential. */
  async authenticate(c: Credential): Promise<Principal> {
    switch (c.kind) {
      case 'api_token':
      case 'agent_token': {
        const t = this.tokens.get(hashToken(c.value));
        if (!t || t.kind !== c.kind || (t.expires !== undefined && t.expires <= this.now().getTime())) throw fail(REASON.identityUnauthenticated);
        const p = this.principal(t.principalId);
        if (!p) throw fail(REASON.identityUnauthenticated);
        if (p.disabled) throw fail(REASON.identityDeprovisioned);
        return p;
      }
      case 'oidc_id_token': {
        if (!this.o.verifyOidc) throw fail(REASON.identityUnsupportedCredential);
        let claims;
        try {
          claims = await this.o.verifyOidc(c.value);
        } catch {
          throw fail(REASON.identityUnauthenticated);
        }
        return this.resolveSubject([claims.sub], [claims.preferred_username, claims.email]);
      }
      case 'saml_assertion': {
        if (!this.o.verifySaml) throw fail(REASON.identityUnsupportedCredential);
        let who;
        try {
          who = await this.o.verifySaml(c.value);
        } catch {
          throw fail(REASON.identityUnauthenticated);
        }
        return this.resolveSubject([who.nameId], [who.nameId, ...(who.attributes['email'] ?? [])]);
      }
      default:
        throw fail(REASON.identityUnsupportedCredential);
    }
  }

  /** Matches the IdP's subject to a provisioned user by externalId, then by userName. Only provisioned users sign in. */
  private resolveSubject(externalIds: string[], names: (string | undefined)[]): Principal {
    const all = this.listUsers();
    const matches = (u: ScimUser) =>
      externalIds.some((e) => e && u.externalId === e) || names.some((n) => n && (u.userName.toLowerCase() === n.toLowerCase() || u.emails.some((m) => m.toLowerCase() === n.toLowerCase())));
    const hits = all.filter(matches);
    const live = hits.find((u) => u.active && !this.disabled.has(u.principalId));
    if (live) return this.buildUser(live);
    if (hits.length) throw fail(REASON.identityDeprovisioned);
    throw fail(REASON.identityUnauthenticated);
  }

  lookupBySCIM(scimId: string): Principal {
    const u = this.users.get(scimId);
    if (!u) throw fail(REASON.identityNotFound, scimId);
    return this.buildUser(u);
  }

  /** Idempotent. Keeps history; only disables. */
  deprovision(principalId: string): void {
    const u = [...this.users.values()].find((x) => x.principalId === principalId);
    if (u) this.deprovisionUser(u);
    else if (this.extra.has(principalId)) this.disabled.add(principalId);
    else throw fail(REASON.identityNotFound, principalId);
    this.save();
  }

  /** Issues a token for a principal and returns it once; only its hash is kept. */
  issueToken(principalId: string, kind: 'api_token' | 'agent_token' = 'api_token', ttlMs?: number): string {
    const p = this.principal(principalId);
    if (!p) throw fail(REASON.identityNotFound, principalId);
    if (p.disabled) throw fail(REASON.identityDeprovisioned);
    const token = `kqa_${randomBytes(32).toString('base64url')}`;
    this.tokens.set(hashToken(token), { principalId, kind, ...(ttlMs ? { expires: this.now().getTime() + ttlMs } : {}) });
    this.save();
    return token;
  }

  revokeToken(token: string): void {
    this.tokens.delete(hashToken(token));
    this.save();
  }
}

export class ScimConflict extends Error {}
export class ScimInvalid extends Error {}
