/**
 * Ported from KaaS-team/factory@c04906f797376179be9081930d33e04ab6535f99 ee/contract/reference_test.go (canonical, chainHash, refAudit) and ee/contract/audit.go
 * Original licence: Apache-2.0. The file-backed log is new: one AuditEvent per line, the shape the dashboard admin pages read.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ContractError, REASON, type AuditEvent, type AuditQuery } from './contract.ts';

export const GENESIS = '0'.repeat(64);

/** RFC 8785 string form for the subset the contract uses. */
function jcsString(s: string): string {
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

/** The contract's canonical form: eight members in byte order, no whitespace, time to the millisecond. */
export function canonical(e: Pick<AuditEvent, 'seq' | 'time' | 'actor' | 'action' | 'resource' | 'outcome' | 'reason' | 'data'>): string {
  const data = e.data ?? {};
  const dataText = `{${Object.keys(data)
    .sort()
    .map((k) => `${jcsString(k)}:${jcsString(data[k] ?? '')}`)
    .join(',')}}`;
  const time = new Date(e.time).toISOString();
  return `{"action":${jcsString(e.action)},"actor":${jcsString(e.actor)},"data":${dataText},"outcome":${jcsString(e.outcome)},"reason":${jcsString(e.reason ?? '')},"resource":${jcsString(e.resource)},"seq":${e.seq},"time":${jcsString(time)}}`;
}

export function chainHash(prevHex: string, e: AuditEvent): string {
  const prev = Buffer.from(prevHex, 'hex');
  if (prev.length !== 32) throw new Error(`bad prev hash "${prevHex}"`);
  return createHash('sha256').update(prev).update(canonical(e), 'utf8').digest('hex');
}

/** What a caller supplies to record. Seq, prev_hash and hash are set by the log. */
export type AuditInput = Omit<AuditEvent, 'seq' | 'time' | 'prev_hash' | 'hash' | 'reason'> & { time?: string; reason?: string };

/** The append-only, hash-chained audit log. Optionally backed by a JSONL file. */
export class AuditLog {
  private readonly events: AuditEvent[] = [];
  private readonly path: string | undefined;
  private readonly now: () => Date;

  constructor(opts: { path?: string; now?: () => Date } = {}) {
    this.path = opts.path;
    this.now = opts.now ?? (() => new Date());
    if (this.path && existsSync(this.path)) {
      for (const line of readFileSync(this.path, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        this.events.push(JSON.parse(line) as AuditEvent);
      }
    } else if (this.path) mkdirSync(dirname(this.path), { recursive: true });
  }

  record(e: AuditInput): AuditEvent {
    const last = this.events[this.events.length - 1];
    const stored: AuditEvent = {
      seq: this.events.length + 1,
      time: new Date(e.time ?? this.now().toISOString()).toISOString(),
      actor: e.actor,
      action: e.action,
      resource: e.resource,
      outcome: e.outcome,
      reason: e.reason ?? '',
      ...(e.data && Object.keys(e.data).length ? { data: { ...e.data } } : {}),
      prev_hash: last ? last.hash : GENESIS,
      hash: '',
    };
    stored.hash = chainHash(stored.prev_hash, stored);
    if (this.path) appendFileSync(this.path, `${JSON.stringify(stored)}\n`);
    this.events.push(stored);
    return { ...stored };
  }

  /** Recomputes every hash from the first event; throws ErrChainBroken naming the first bad seq. */
  verify(): void {
    let prev = GENESIS;
    for (let i = 0; i < this.events.length; i++) {
      const e = this.events[i] as AuditEvent;
      let ok = e.seq === i + 1 && e.prev_hash === prev;
      try {
        ok = ok && chainHash(prev, e) === e.hash;
      } catch {
        ok = false;
      }
      if (!ok) throw new ContractError(REASON.auditChainBroken, `at seq ${i + 1}`);
      prev = e.hash;
    }
  }

  /** Oldest first. Since is inclusive, until exclusive, limit 0 or absent means none. */
  search(q: AuditQuery = {}): AuditEvent[] {
    const since = q.since ? Date.parse(q.since) : undefined;
    const until = q.until ? Date.parse(q.until) : undefined;
    const out: AuditEvent[] = [];
    for (const e of this.events) {
      const t = Date.parse(e.time);
      if ((q.actor && e.actor !== q.actor) || (q.action && e.action !== q.action) || (q.outcome && e.outcome !== q.outcome)) continue;
      if ((since !== undefined && t < since) || (until !== undefined && t >= until)) continue;
      out.push({ ...e });
      if (q.limit && out.length === q.limit) break;
    }
    return out;
  }

  all(): AuditEvent[] {
    return this.events.map((e) => ({ ...e }));
  }

  /** Test seam: the stored events, mutable, so a test can tamper with one. */
  get unsafeEvents(): AuditEvent[] {
    return this.events;
  }
}
