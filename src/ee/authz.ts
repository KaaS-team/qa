/**
 * Ported from KaaS-team/factory@c04906f797376179be9081930d33e04ab6535f99 ee/contract/reference_test.go (refAuthorizer) and ee/contract/authz.go
 * Original licence: Apache-2.0.
 */
import { ACTIONS, GRANTS, ORG_ONLY_ACTIONS, REASON, type Action, type Decision, type Principal, type ReasonCode, type Resource, type Scope } from './contract.ts';

const deny = (reason: ReasonCode): Decision => ({ allow: false, reason });

function covers(s: Scope, r: Resource): boolean {
  switch (s.kind) {
    case 'org':
      return s.id === r.org;
    case 'team':
      return !!r.team && s.id === r.team;
    case 'repo':
      return !!r.repo && s.id === r.repo;
    default:
      return false;
  }
}

/**
 * Decides whether a principal may take an action on a resource. Never throws and gives the same
 * answer for the same inputs. Bindings add up and no binding removes a grant.
 */
export function can(p: Principal, a: string, r: Resource): Decision {
  if (!(ACTIONS as readonly string[]).includes(a)) return deny(REASON.unknownAction);
  if (p.disabled) return deny(REASON.deprovisioned);
  if (r.org !== p.org) return deny(REASON.crossOrg);
  if (a === 'approve' && p.kind !== 'user') return deny(REASON.humanRequired);
  let covered = false;
  let narrow = false;
  for (const b of p.roles ?? []) {
    if (!covers(b.scope, r)) continue;
    covered = true;
    if (!(GRANTS[b.role] ?? []).includes(a as Action)) continue;
    if (!ORG_ONLY_ACTIONS.includes(a as Action) || b.scope.kind === 'org') return { allow: true, reason: REASON.granted };
    narrow = true;
  }
  if (!covered) return deny(REASON.noBinding);
  if (narrow) return deny(REASON.scopeTooNarrow);
  return deny(REASON.roleLacksAction);
}

export interface Authorizer { can(p: Principal, a: string, r: Resource): Decision }

/** The RBAC authorizer: org, team and repo role bindings over the contract's Grants table. */
export const rbacAuthorizer: Authorizer = { can };
