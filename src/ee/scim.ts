/**
 * SCIM 2.0 (RFC 7643, 7644) Users and Groups over node:http, mounted under /scim/v2.
 * Authenticated by one provisioning bearer token, kept as a hash. A user created here can sign in
 * through SSO; its roles come from its IdP groups through the group map; DELETE or active=false
 * deprovisions. Every write lands in the audit log.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuditLog } from './audit.ts';
import { ContractError, REASON } from './contract.ts';
import { IdentityStore, ScimConflict, ScimInvalid, type ScimGroup, type ScimUser } from './identity.ts';

export const SCIM_BASE = '/scim/v2';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const MAX_BODY = 1_000_000;

export interface ScimOptions {
  identity: IdentityStore;
  audit?: AuditLog;
  /** sha256 hex of the provisioning bearer token. */
  tokenSha256: string;
  /** Public base URL, no trailing slash, for `meta.location`. */
  baseUrl?: string;
}

class HttpError extends Error {
  readonly status: number;
  readonly scimType?: string;
  constructor(status: number, detail: string, scimType?: string) {
    super(detail);
    this.status = status;
    this.scimType = scimType;
  }
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function boolOf(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && /^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  throw new HttpError(400, 'active must be true or false', 'invalidValue');
}

function userFields(b: Json): { userName?: string; externalId?: string; displayName?: string; emails?: string[]; active?: boolean } {
  const out: ReturnType<typeof userFields> = {};
  if (b['userName'] !== undefined) {
    if (typeof b['userName'] !== 'string' || !b['userName']) throw new HttpError(400, 'userName is required', 'invalidValue');
    out.userName = b['userName'];
  }
  if (typeof b['externalId'] === 'string') out.externalId = b['externalId'];
  if (typeof b['displayName'] === 'string') out.displayName = b['displayName'];
  if (Array.isArray(b['emails'])) out.emails = b['emails'].flatMap((e) => (isObj(e) && typeof e['value'] === 'string' ? [e['value']] : []));
  if (b['active'] !== undefined) out.active = boolOf(b['active']);
  return out;
}

function renderUser(u: ScimUser, id: IdentityStore, base: string): Json {
  return {
    schemas: [USER_SCHEMA],
    id: u.scimId,
    ...(u.externalId ? { externalId: u.externalId } : {}),
    userName: u.userName,
    ...(u.displayName ? { displayName: u.displayName } : {}),
    emails: u.emails.map((value, i) => ({ value, primary: i === 0 })),
    active: u.active && !id.principal(u.principalId)?.disabled,
    groups: id.groupsOf(u.scimId).map((g) => ({ value: g.id, display: g.displayName, $ref: `${base}${SCIM_BASE}/Groups/${g.id}` })),
    meta: { resourceType: 'User', created: u.created, lastModified: u.lastModified, location: `${base}${SCIM_BASE}/Users/${u.scimId}` },
  };
}

function renderGroup(g: ScimGroup, id: IdentityStore, base: string): Json {
  return {
    schemas: [GROUP_SCHEMA],
    id: g.id,
    ...(g.externalId ? { externalId: g.externalId } : {}),
    displayName: g.displayName,
    members: g.members.map((m) => ({ value: m, display: id.getUser(m)?.userName, $ref: `${base}${SCIM_BASE}/Users/${m}` })),
    meta: { resourceType: 'Group', created: g.created, lastModified: g.lastModified, location: `${base}${SCIM_BASE}/Groups/${g.id}` },
  };
}

/** `userName eq "x"`, `displayName eq "x"` and `externalId eq "x"`; anything else is an invalid filter. */
function parseFilter(f: string | null): { attr: string; value: string } | undefined {
  if (!f) return undefined;
  const m = /^\s*(userName|displayName|externalId|id)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(f);
  if (!m) throw new HttpError(400, 'Only the filter `<attribute> eq "<value>"` is supported.', 'invalidFilter');
  return { attr: m[1] as string, value: (m[2] as string).replace(/\\(.)/g, '$1') };
}

function page<T>(items: T[], q: URLSearchParams, render: (t: T) => Json): Json {
  const start = Math.max(1, Number(q.get('startIndex') ?? 1) || 1);
  const count = Math.min(200, Math.max(0, Number(q.get('count') ?? 100) || 0));
  const slice = items.slice(start - 1, start - 1 + count);
  return { schemas: [LIST], totalResults: items.length, startIndex: start, itemsPerPage: slice.length, Resources: slice.map(render) };
}

/** Applies RFC 7644 PatchOp operations to the fields this server stores. */
function patchUser(ops: Json[]): ReturnType<typeof userFields> {
  const acc: Json = {};
  for (const op of ops) {
    const verb = String(op['op'] ?? '').toLowerCase();
    if (!['add', 'replace', 'remove'].includes(verb)) throw new HttpError(400, `Unknown op ${String(op['op'])}`, 'invalidSyntax');
    const path = typeof op['path'] === 'string' ? op['path'] : '';
    if (verb === 'remove') {
      if (path === 'displayName') acc['displayName'] = '';
      else if (path === 'externalId') acc['externalId'] = '';
      else if (path === 'active') throw new HttpError(400, 'active cannot be removed', 'mutability');
      continue;
    }
    if (!path && isObj(op['value'])) Object.assign(acc, op['value']);
    else if (/^(active|userName|displayName|externalId)$/.test(path)) acc[path] = op['value'];
    else if (/^emails/.test(path)) acc['emails'] = Array.isArray(op['value']) ? op['value'] : [{ value: op['value'] }];
  }
  return userFields(acc);
}

function memberIds(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : isObj(v) ? [v] : [];
  return arr.flatMap((m) => (isObj(m) && typeof m['value'] === 'string' ? [m['value']] : []));
}

function patchGroup(ops: Json[]): { displayName?: string; externalId?: string; members?: string[]; addMembers?: string[]; removeMembers?: string[] } {
  const out: ReturnType<typeof patchGroup> = {};
  for (const op of ops) {
    const verb = String(op['op'] ?? '').toLowerCase();
    if (!['add', 'replace', 'remove'].includes(verb)) throw new HttpError(400, `Unknown op ${String(op['op'])}`, 'invalidSyntax');
    const path = typeof op['path'] === 'string' ? op['path'] : '';
    if (path === 'members' || (!path && isObj(op['value']) && 'members' in op['value'])) {
      const ids = memberIds(path ? op['value'] : (op['value'] as Json)['members']);
      if (verb === 'add') out.addMembers = [...(out.addMembers ?? []), ...ids];
      else if (verb === 'replace') out.members = ids;
      else if (ids.length) out.removeMembers = [...(out.removeMembers ?? []), ...ids];
      else out.members = [];
      continue;
    }
    const m = /^members\[value eq "([^"]+)"\]$/.exec(path);
    if (m) {
      if (verb !== 'remove') throw new HttpError(400, 'Only remove takes a members filter', 'invalidPath');
      out.removeMembers = [...(out.removeMembers ?? []), m[1] as string];
      continue;
    }
    const val = !path && isObj(op['value']) ? op['value'] : { [path]: op['value'] };
    if (typeof val['displayName'] === 'string') out.displayName = val['displayName'];
    if (typeof val['externalId'] === 'string') out.externalId = val['externalId'];
  }
  return out;
}

async function body(req: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > MAX_BODY) throw new HttpError(413, 'Body too large', 'tooLarge');
    chunks.push(c as Buffer);
  }
  if (n === 0) return {};
  try {
    const v: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!isObj(v)) throw new Error('not an object');
    return v;
  } catch {
    throw new HttpError(400, 'The body is not a JSON object.', 'invalidSyntax');
  }
}

/** Returns a handler that answers /scim/v2/* and returns false for any other path. */
export function scimHandler(o: ScimOptions): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  const { identity: id } = o;
  const want = Buffer.from(o.tokenSha256, 'hex');
  const base = (o.baseUrl ?? '').replace(/\/+$/, '');
  const audit = (op: string, outcome: 'allow' | 'deny', data: Record<string, string>) =>
    o.audit?.record({ actor: 'scim', action: 'admin.users', resource: id.org, outcome, reason: outcome === 'allow' ? REASON.granted : REASON.identityUnauthenticated, data: { op, ...data } });

  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://scim.invalid');
    if (url.pathname !== SCIM_BASE && !url.pathname.startsWith(`${SCIM_BASE}/`)) return false;
    const send = (status: number, v?: Json) => {
      res.writeHead(status, { 'content-type': 'application/scim+json', 'cache-control': 'no-store' });
      res.end(v ? JSON.stringify(v) : undefined);
    };
    try {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
      const got = createHash('sha256')
        .update(m?.[1] ?? '')
        .digest();
      if (!m || got.length !== want.length || !timingSafeEqual(got, want)) {
        audit('auth', 'deny', { path: url.pathname });
        res.setHeader('www-authenticate', 'Bearer realm="scim"');
        throw new HttpError(401, 'Authentication required.');
      }
      const parts = url.pathname.slice(SCIM_BASE.length).split('/').filter(Boolean);
      const [kind, rid] = parts;
      const method = req.method ?? 'GET';
      if (parts.length > 2) throw new HttpError(404, 'Not found.');

      if (kind === 'ServiceProviderConfig' && !rid && method === 'GET') {
        return send(200, { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'], patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 }, changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false }, authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'A provisioning bearer token.' }] }), true;
      }
      if (kind === 'ResourceTypes' && !rid && method === 'GET') {
        return send(200, page([{ id: 'User', name: 'User', endpoint: '/Users', schema: USER_SCHEMA }, { id: 'Group', name: 'Group', endpoint: '/Groups', schema: GROUP_SCHEMA }], url.searchParams, (x) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], ...x }))), true;
      }

      if (kind === 'Users') {
        if (!rid && method === 'POST') {
          const f = userFields(await body(req));
          if (!f.userName) throw new HttpError(400, 'userName is required', 'invalidValue');
          const u = id.createUser({ ...f, userName: f.userName });
          audit('create_user', 'allow', { scim_id: u.scimId, principal: u.principalId });
          return send(201, renderUser(u, id, base)), true;
        }
        if (!rid && method === 'GET') {
          const f = parseFilter(url.searchParams.get('filter'));
          const all = id.listUsers().filter((u) => !f || (f.attr.toLowerCase() === 'username' ? u.userName.toLowerCase() === f.value.toLowerCase() : f.attr.toLowerCase() === 'externalid' ? u.externalId === f.value : u.scimId === f.value));
          return send(200, page(all, url.searchParams, (u) => renderUser(u, id, base))), true;
        }
        if (rid) {
          const u = id.getUser(rid);
          if (!u) throw new HttpError(404, `User ${rid} not found.`);
          if (method === 'GET') return send(200, renderUser(u, id, base)), true;
          if (method === 'DELETE') {
            id.deprovision(u.principalId);
            audit('deprovision_user', 'allow', { scim_id: rid, principal: u.principalId });
            return send(204), true;
          }
          if (method === 'PUT' || method === 'PATCH') {
            const b = await body(req);
            let ch;
            if (method === 'PUT') ch = userFields(b);
            else {
              if (!Array.isArray(b['Operations']) || !(Array.isArray(b['schemas']) && b['schemas'].includes(PATCH))) throw new HttpError(400, 'A PatchOp body is required.', 'invalidSyntax');
              ch = patchUser(b['Operations'].filter(isObj));
            }
            const next = id.updateUser(rid, ch);
            audit(ch.active === false ? 'deprovision_user' : 'update_user', 'allow', { scim_id: rid, principal: next.principalId });
            return send(200, renderUser(next, id, base)), true;
          }
        }
      }

      if (kind === 'Groups') {
        if (!rid && method === 'POST') {
          const b = await body(req);
          if (typeof b['displayName'] !== 'string' || !b['displayName']) throw new HttpError(400, 'displayName is required', 'invalidValue');
          const g = id.createGroup({ displayName: b['displayName'], externalId: typeof b['externalId'] === 'string' ? b['externalId'] : undefined, members: memberIds(b['members']) });
          audit('create_group', 'allow', { group: g.displayName, scim_id: g.id });
          return send(201, renderGroup(g, id, base)), true;
        }
        if (!rid && method === 'GET') {
          const f = parseFilter(url.searchParams.get('filter'));
          const all = id.listGroups().filter((g) => !f || (f.attr.toLowerCase() === 'displayname' ? g.displayName === f.value : f.attr.toLowerCase() === 'externalid' ? g.externalId === f.value : g.id === f.value));
          return send(200, page(all, url.searchParams, (g) => renderGroup(g, id, base))), true;
        }
        if (rid) {
          const g = id.getGroup(rid);
          if (!g) throw new HttpError(404, `Group ${rid} not found.`);
          if (method === 'GET') return send(200, renderGroup(g, id, base)), true;
          if (method === 'DELETE') {
            id.deleteGroup(rid);
            audit('delete_group', 'allow', { group: g.displayName, scim_id: rid });
            return send(204), true;
          }
          if (method === 'PUT' || method === 'PATCH') {
            const b = await body(req);
            let ch;
            if (method === 'PUT') {
              if (typeof b['displayName'] !== 'string' || !b['displayName']) throw new HttpError(400, 'displayName is required', 'invalidValue');
              ch = { displayName: b['displayName'], members: memberIds(b['members']) };
            } else {
              if (!Array.isArray(b['Operations']) || !(Array.isArray(b['schemas']) && b['schemas'].includes(PATCH))) throw new HttpError(400, 'A PatchOp body is required.', 'invalidSyntax');
              ch = patchGroup(b['Operations'].filter(isObj));
            }
            const next = id.updateGroup(rid, ch);
            audit('update_group', 'allow', { group: next.displayName, scim_id: rid });
            return send(200, renderGroup(next, id, base)), true;
          }
        }
      }
      throw new HttpError(kind && method ? 405 : 404, 'Not supported.');
    } catch (e) {
      if (e instanceof HttpError) send(e.status, { schemas: [ERROR], status: String(e.status), ...(e.scimType ? { scimType: e.scimType } : {}), detail: e.message });
      else if (e instanceof ScimConflict) send(409, { schemas: [ERROR], status: '409', scimType: 'uniqueness', detail: e.message });
      else if (e instanceof ScimInvalid) send(400, { schemas: [ERROR], status: '400', scimType: 'invalidValue', detail: e.message });
      else if (e instanceof ContractError && e.code === REASON.identityNotFound) send(404, { schemas: [ERROR], status: '404', detail: 'Not found.' });
      else {
        send(500, { schemas: [ERROR], status: '500', detail: 'The server could not finish.' });
      }
    }
    return true;
  };
}
