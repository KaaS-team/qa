/**
 * Ported from KaaS-team/factory@c04906f797376179be9081930d33e04ab6535f99 ee/contract/reference_test.go (refCompiler, refPolicy) and ee/contract/policy.go
 * Original licence: Apache-2.0. Layers are JSON objects of the PolicyFile shape; there is no TOML reader.
 */
import { ContractError, POLICY_VERSION, REASON, type BudgetLimit, type Decision, type Layer, type PolicyFile, type PolicyRequest } from './contract.ts';

const ORDER: Layer[] = ['org', 'team', 'repo'];

function egressMatch(entry: string, host: string): boolean {
  if (entry.startsWith('*')) {
    const d = entry.slice(1);
    return d.startsWith('.') && host.endsWith(d);
  }
  return entry === host;
}

/** The first child entry the parent does not cover, or undefined. */
function uncovered(parent: string[], child: string[], egress: boolean): string | undefined {
  for (const c of child) {
    let ok = parent.includes(c);
    for (const p of parent) {
      if (egress && !ok && p.startsWith('*.')) ok = c.replace(/^\*/, '').endsWith(p.slice(1));
    }
    if (!ok) return c;
  }
  return undefined;
}

export interface Policy {
  evaluate(r: PolicyRequest): Decision;
  budgets(): BudgetLimit[];
}

class EffectivePolicy implements Policy {
  models: string[] = [];
  harnesses: string[] = [];
  mcp: string[] = [];
  egress: string[] = [];
  merge: string[] = [];
  approval: string[] = [];
  limits: BudgetLimit[] = [];

  evaluate(r: PolicyRequest): Decision {
    const allow: Decision = { allow: true, reason: REASON.policyAllowed };
    const notListed: Decision = { allow: false, reason: REASON.policyNotAllowlisted };
    const inList = (list: string[], match: (e: string) => boolean) => (list.some(match) ? allow : notListed);
    const eq = (e: string) => e === r.value;
    switch (r.check) {
      case 'model':
        return inList(this.models, eq);
      case 'harness':
        return inList(this.harnesses, eq);
      case 'mcp_server':
        return inList(this.mcp, eq);
      case 'auto_merge':
        return inList(this.merge, eq);
      case 'egress_host':
        return inList(this.egress, (e) => egressMatch(e, r.value));
      case 'action':
        return this.approval.includes(r.value) && !r.human_approved ? { allow: false, reason: REASON.policyApprovalRequired } : allow;
      default:
        return { allow: false, reason: REASON.policyUnknownCheck };
    }
  }

  budgets(): BudgetLimit[] {
    return this.limits.map((l) => ({ ...l }));
  }
}

/** Layers org, then at most one team, then at most one repo. A lower layer may only narrow. */
export function compilePolicy(...files: PolicyFile[]): Policy {
  if (files.length === 0 || files[0]?.layer !== 'org') throw new ContractError(REASON.policyLayerOrder, 'the first layer must be org');
  const p = new EffectivePolicy();
  let last = -1;
  files.forEach((f, i) => {
    if (f.version !== POLICY_VERSION) throw new ContractError(REASON.policyInvalid, `version ${f.version}`);
    const at = ORDER.indexOf(f.layer);
    if (at <= last) throw new ContractError(REASON.policyLayerOrder, `${f.layer} after ${ORDER[Math.max(last, 0)]}`);
    last = at;
    const lists: { name: string; set: (v: string[]) => void; cur: string[]; src: string[] | undefined; egress: boolean }[] = [
      { name: 'models', set: (v) => (p.models = v), cur: p.models, src: f.models?.allowed, egress: false },
      { name: 'harnesses', set: (v) => (p.harnesses = v), cur: p.harnesses, src: f.harnesses?.allowed, egress: false },
      { name: 'mcp', set: (v) => (p.mcp = v), cur: p.mcp, src: f.mcp?.allowed_servers, egress: false },
      { name: 'egress', set: (v) => (p.egress = v), cur: p.egress, src: f.egress?.allowed_hosts, egress: true },
      { name: 'merge', set: (v) => (p.merge = v), cur: p.merge, src: f.merge?.auto_merge_risk, egress: false },
    ];
    for (const l of lists) {
      if (!l.src) continue;
      if (i > 0) {
        const e = uncovered(l.cur, l.src, l.egress);
        if (e !== undefined) throw new ContractError(REASON.policyWidening, `${f.layer} ${l.name} adds "${e}"`);
      }
      l.set([...l.src]);
    }
    for (const a of f.approval?.require_human ?? []) if (!p.approval.includes(a)) p.approval.push(a);
    for (const b of f.budgets ?? []) {
      const j = p.limits.findIndex((o) => o.scope === b.scope && o.id === b.id && o.period === b.period);
      const cur = p.limits[j];
      if (!cur) p.limits.push({ ...b });
      else if (b.usd > cur.usd) throw new ContractError(REASON.policyWidening, `${f.layer} budget ${b.scope}/${b.id}`);
      else cur.usd = b.usd;
    }
  });
  return p;
}
