/** Runs every case of the shared ee contract fixture (KaaS-team/factory ee/contract/testdata/conformance.json) against the TS port. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AuditLog, GENESIS, canonical } from '../src/ee/audit.ts';
import { can } from '../src/ee/authz.ts';
import { Budget } from '../src/ee/budget.ts';
import { ACTIONS, GRANTS, ROLES, ContractError, type Action, type AuditEvent, type BudgetKey, type BudgetLimit, type Check, type Decision, type Micros, type Principal, type PolicyFile, type PolicyRequest, type Resource } from '../src/ee/contract.ts';
import { compilePolicy } from '../src/ee/policy.ts';

interface Fixture {
  version: number;
  authz: { name: string; principal: Principal; action: string; resource: Resource; want: Decision }[];
  policy: { name: string; layers: PolicyFile[]; want_error: string | null; checks?: { request: PolicyRequest; want: Decision }[]; want_budgets?: BudgetLimit[] }[];
  audit: {
    genesis_prev_hash: string;
    events: (Omit<AuditEvent, 'seq' | 'prev_hash' | 'hash'>)[];
    want: { seq: number; canonical: string; prev_hash: string; hash: string }[];
    tamper: { seq: number; field: string; value: string; want_broken_seq: number };
  };
  budget: {
    name: string;
    limits: { key: BudgetKey; micros: Micros }[];
    steps: { op: string; ref?: string; keys?: BudgetKey[]; key?: BudgetKey; amount?: Micros; want?: Micros; want_ok?: boolean; want_error?: string }[];
  }[];
}

const fx = JSON.parse(readFileSync(new URL('./fixtures/ee/conformance.json', import.meta.url), 'utf8')) as Fixture;

/** Runs fn and returns the contract error code it throws, or '' when it does not throw. */
function codeOf(fn: () => unknown): string {
  try {
    fn();
    return '';
  } catch (e) {
    assert.ok(e instanceof ContractError, `unexpected error ${String(e)}`);
    return e.code;
  }
}

test('fixture is version 1', () => assert.equal(fx.version, 1));

test('authz: every case', () => {
  assert.ok(fx.authz.length > 0);
  for (const c of fx.authz) {
    const got = can(c.principal, c.action, c.resource);
    assert.equal(got.allow, c.want.allow, c.name);
    assert.equal(got.reason, c.want.reason, c.name);
  }
});

test('policy: every case', () => {
  for (const c of fx.policy) {
    if (c.want_error) {
      assert.equal(codeOf(() => compilePolicy(...c.layers)), c.want_error, c.name);
      continue;
    }
    const p = compilePolicy(...c.layers);
    for (const ch of c.checks ?? []) {
      const got = p.evaluate(ch.request);
      assert.equal(got.allow, ch.want.allow, `${c.name} ${JSON.stringify(ch.request)}`);
      assert.equal(got.reason, ch.want.reason, `${c.name} ${JSON.stringify(ch.request)}`);
    }
    if (c.want_budgets) {
      const key = (l: BudgetLimit) => `${l.scope}/${l.id}/${l.period}`;
      const sort = (a: BudgetLimit[]) => [...a].sort((x, y) => key(x).localeCompare(key(y)));
      assert.deepEqual(sort(p.budgets()), sort(c.want_budgets), c.name);
    }
  }
});

test('audit: canonical form, chain and tamper detection', () => {
  const c = fx.audit;
  const log = new AuditLog();
  c.events.forEach((e, i) => {
    const got = log.record(e);
    const w = c.want[i];
    assert.ok(w);
    assert.equal(canonical(got), w.canonical, `seq ${w.seq} canonical`);
    assert.deepEqual({ seq: got.seq, prev_hash: got.prev_hash, hash: got.hash }, { seq: w.seq, prev_hash: w.prev_hash, hash: w.hash });
  });
  assert.equal(c.want[0]?.prev_hash, c.genesis_prev_hash);
  assert.equal(GENESIS, c.genesis_prev_hash);
  log.verify();
  const allow = log.search({ outcome: 'allow', limit: 1 });
  assert.deepEqual(allow.map((e) => e.seq), [1]);
  const win = log.search({ since: c.events[1]?.time, until: c.events[2]?.time });
  assert.deepEqual(win.map((e) => e.seq), [2]);
  assert.equal(c.tamper.field, 'actor');
  (log.unsafeEvents[c.tamper.seq - 1] as AuditEvent).actor = c.tamper.value;
  let err: unknown;
  try {
    log.verify();
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof ContractError);
  assert.equal(err.code, 'audit.chain_broken');
  assert.ok(err.message.endsWith(` seq ${c.tamper.want_broken_seq}`), err.message);
});

test('budget: every case', () => {
  for (const c of fx.budget) {
    const b = new Budget(c.limits);
    const refs = new Map<string, string>();
    c.steps.forEach((s, i) => {
      const name = `${c.name} step ${i + 1} ${s.op}`;
      const ref = (r?: string) => refs.get(r ?? '') ?? r ?? '';
      switch (s.op) {
        case 'reserve': {
          let id = '';
          const code = codeOf(() => (id = b.reserve(s.keys ?? [], s.amount ?? 0).id));
          assert.equal(code, s.want_error ?? '', name);
          if (!code) refs.set(s.ref ?? '', id);
          break;
        }
        case 'commit':
          assert.equal(codeOf(() => b.commit(ref(s.ref), s.amount ?? 0)), s.want_error ?? '', name);
          break;
        case 'release':
          assert.equal(codeOf(() => b.release(ref(s.ref))), s.want_error ?? '', name);
          break;
        case 'remaining': {
          const got = b.remaining(s.key as BudgetKey);
          assert.deepEqual({ remaining: got.remaining, ok: got.ok }, { remaining: s.want ?? 0, ok: s.want_ok ?? false }, name);
          break;
        }
        default:
          assert.fail(`${name}: unknown op`);
      }
    });
  }
});

test('coverage: the cases reach every role and action pair, check and reason code', () => {
  const pairs = new Set<string>();
  const reasons = new Set<string>();
  for (const a of fx.authz) {
    reasons.add(a.want.reason);
    const r = a.principal.roles ?? [];
    if (r.length === 1 && r[0]?.scope.kind === 'org' && a.principal.kind === 'user') pairs.add(`${r[0].role} ${a.action}`);
  }
  const checks = new Set<Check>();
  for (const p of fx.policy) {
    if (p.want_error) reasons.add(p.want_error);
    for (const ch of p.checks ?? []) {
      reasons.add(ch.want.reason);
      checks.add(ch.request.check);
    }
  }
  for (const b of fx.budget) for (const s of b.steps) if (s.want_error) reasons.add(s.want_error);
  for (const r of ROLES) for (const a of ACTIONS) assert.ok(pairs.has(`${r} ${a}`), `no org-scope case for ${r} ${a}`);
  for (const c of ['model', 'harness', 'mcp_server', 'egress_host', 'auto_merge', 'action'] as Check[]) assert.ok(checks.has(c), `no policy case for ${c}`);
  for (const r of ['authz.unknown_action', 'authz.deprovisioned', 'authz.cross_org', 'authz.human_required', 'authz.no_binding', 'authz.scope_too_narrow', 'authz.role_lacks_action', 'authz.granted', 'policy.allowed', 'policy.not_allowlisted', 'policy.approval_required', 'policy.unknown_check', 'policy.widening', 'policy.layer_order', 'policy.invalid', 'budget.exceeded', 'budget.unknown_reservation']) {
    assert.ok(reasons.has(r), `no case expects ${r}`);
  }
});

test('Grants only name known actions', () => {
  for (const r of ROLES) for (const a of GRANTS[r]) assert.ok((ACTIONS as readonly Action[]).includes(a));
});
