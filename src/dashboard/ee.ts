/**
 * Adapter over the ee contract for the admin pages.
 * E4 ports the contract to src/ee; until it lands on main, this file reads the same JSON shapes the
 * contract defines (KaaS-team/factory ee/contract: Principal, RoleBinding, AuditEvent) from the
 * workspace, so the pages need no change when E4 arrives. Replace the bodies here with src/ee calls then.
 *
 * Files, all optional: .kaas-qa/ee/principals.json (Principal[]) and .kaas-qa/ee/audit.jsonl (one
 * AuditEvent per line, oldest first).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type PrincipalKind = 'user' | 'bot' | 'service';
export type Role = 'owner' | 'admin' | 'member' | 'viewer' | 'bot';
export type ScopeKind = 'org' | 'team' | 'repo';

export interface RoleBinding {
  role: Role;
  scope: { kind: ScopeKind; id: string };
}

export interface Principal {
  id: string;
  kind: PrincipalKind;
  org: string;
  teams?: string[];
  roles?: RoleBinding[];
  disabled?: boolean;
  /** Display name. Not in the contract; the dashboard shows the id when it is absent. */
  name?: string;
}

export type Outcome = 'allow' | 'deny' | 'error';

export interface AuditEvent {
  seq: number;
  time: string;
  actor: string;
  action: string;
  resource: string;
  outcome: Outcome;
  reason: string;
  data?: Record<string, string>;
  prev_hash: string;
  hash: string;
}

/** The roles, most power first, as the contract lists them. */
export const ROLES: readonly Role[] = ['owner', 'admin', 'member', 'viewer', 'bot'];

/** The contract's action list, in its order. */
export const ACTIONS: readonly string[] = [
  'run.read', 'run.start', 'run.cancel', 'run.steer', 'run.retry', 'merge', 'approve', 'policy.read',
  'policy.edit', 'budget.read', 'budget.edit', 'audit.read', 'audit.export', 'admin.users',
  'worker.manage', 'repo.connect', 'settings.write',
];

const VIEWER = ['run.read', 'policy.read', 'budget.read'];
const MEMBER = [...VIEWER, 'run.start', 'run.cancel', 'run.steer', 'run.retry', 'merge', 'approve'];
const ADMIN = [...MEMBER, 'policy.edit', 'budget.edit', 'audit.read', 'audit.export', 'worker.manage', 'repo.connect', 'settings.write'];

/** The contract's Grants table. */
export const GRANTS: Readonly<Record<Role, readonly string[]>> = {
  viewer: VIEWER,
  bot: ['run.read', 'run.start', 'run.steer', 'run.retry', 'policy.read', 'budget.read'],
  member: MEMBER,
  admin: ADMIN,
  owner: [...ADMIN, 'admin.users'],
};

/** Actions only an org-scope binding grants. */
export const ORG_ONLY: readonly string[] = ['audit.export', 'admin.users', 'worker.manage'];

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

const eeDir = (root: string) => join(root, '.kaas-qa', 'ee');

export function listPrincipals(root: string): Principal[] {
  const v = readJson<unknown>(join(eeDir(root), 'principals.json'), []);
  if (!Array.isArray(v)) return [];
  return (v as Principal[]).filter((p) => p && typeof p.id === 'string' && typeof p.org === 'string');
}

export function readAudit(root: string): AuditEvent[] {
  const path = join(eeDir(root), 'audit.jsonl');
  if (!existsSync(path)) return [];
  const out: AuditEvent[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as AuditEvent);
    } catch {
      // A torn last line is skipped; verifyChain reports the gap through seq.
    }
  }
  return out;
}

function jsonString(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (c === 8) out += '\\b';
    else if (c === 9) out += '\\t';
    else if (c === 10) out += '\\n';
    else if (c === 12) out += '\\f';
    else if (c === 13) out += '\\r';
    else if (c < 0x20) out += `\\u00${c.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

/** The contract's canonical form of one event: eight members, sorted, no whitespace. */
export function canonical(e: AuditEvent): string {
  const data = e.data ?? {};
  const dataText = `{${Object.keys(data)
    .sort()
    .map((k) => `${jsonString(k)}:${jsonString(data[k] ?? '')}`)
    .join(',')}}`;
  const time = new Date(e.time).toISOString();
  return `{"action":${jsonString(e.action)},"actor":${jsonString(e.actor)},"data":${dataText},"outcome":${jsonString(e.outcome)},"reason":${jsonString(e.reason ?? '')},"resource":${jsonString(e.resource)},"seq":${e.seq},"time":${jsonString(time)}}`;
}

export function chainHash(prevHex: string, e: AuditEvent): string {
  const prev = prevHex ? Buffer.from(prevHex, 'hex') : Buffer.alloc(32);
  return createHash('sha256').update(prev).update(canonical(e), 'utf8').digest('hex');
}

/** Recomputes the chain. Returns the first bad seq, or null when every event checks out. */
export function verifyChain(events: AuditEvent[]): number | null {
  let prev = '';
  for (let i = 0; i < events.length; i++) {
    const e = events[i] as AuditEvent;
    if (e.seq !== i + 1 || e.prev_hash !== (prev || '0'.repeat(64)) || e.hash !== chainHash(prev, e)) return e.seq ?? i + 1;
    prev = e.hash;
  }
  return null;
}
