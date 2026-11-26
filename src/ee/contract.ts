/**
 * Ported from KaaS-team/factory@c04906f797376179be9081930d33e04ab6535f99 ee/contract/identity.go, ee/contract/authz.go, ee/contract/policy.go, ee/contract/audit.go, ee/contract/budget.go, ee/contract/reason.go
 * Original licence: Apache-2.0. Types and constants only; the behaviour lives in the sibling files.
 */

export type PrincipalKind = 'user' | 'bot' | 'service';

export type Action =
  | 'run.read' | 'run.start' | 'run.cancel' | 'run.steer' | 'run.retry' | 'merge' | 'approve'
  | 'policy.read' | 'policy.edit' | 'budget.read' | 'budget.edit' | 'audit.read' | 'audit.export'
  | 'admin.users' | 'worker.manage' | 'repo.connect' | 'settings.write';

/** Every action, in the contract's order. */
export const ACTIONS: readonly Action[] = [
  'run.read', 'run.start', 'run.cancel', 'run.steer', 'run.retry', 'merge', 'approve', 'policy.read',
  'policy.edit', 'budget.read', 'budget.edit', 'audit.read', 'audit.export', 'admin.users',
  'worker.manage', 'repo.connect', 'settings.write',
];

/** Granted only by a binding at org scope. */
export const ORG_ONLY_ACTIONS: readonly Action[] = ['audit.export', 'admin.users', 'worker.manage'];

export type Role = 'owner' | 'admin' | 'member' | 'viewer' | 'bot';
export const ROLES: readonly Role[] = ['owner', 'admin', 'member', 'viewer', 'bot'];

const VIEWER: Action[] = ['run.read', 'policy.read', 'budget.read'];
const MEMBER: Action[] = [...VIEWER, 'run.start', 'run.cancel', 'run.steer', 'run.retry', 'merge', 'approve'];
const ADMIN: Action[] = [...MEMBER, 'policy.edit', 'budget.edit', 'audit.read', 'audit.export', 'worker.manage', 'repo.connect', 'settings.write'];

/** The one table of what each role grants. */
export const GRANTS: Readonly<Record<Role, readonly Action[]>> = {
  viewer: VIEWER,
  bot: ['run.read', 'run.start', 'run.steer', 'run.retry', 'policy.read', 'budget.read'],
  member: MEMBER,
  admin: ADMIN,
  owner: [...ADMIN, 'admin.users'],
};

export type ScopeKind = 'org' | 'team' | 'repo';
export interface Scope { kind: ScopeKind; id: string }
export interface RoleBinding { role: Role; scope: Scope }
export interface Resource { org: string; team?: string; repo?: string }

export interface Principal {
  id: string;
  kind: PrincipalKind;
  org: string;
  teams?: string[];
  roles?: RoleBinding[];
  disabled?: boolean;
}

export type CredentialKind = 'oidc_id_token' | 'saml_assertion' | 'api_token' | 'agent_token';
export interface Credential { kind: CredentialKind; value: string }

/** Reason codes. They never change meaning once shipped. */
export const REASON = {
  unknownAction: 'authz.unknown_action',
  deprovisioned: 'authz.deprovisioned',
  crossOrg: 'authz.cross_org',
  humanRequired: 'authz.human_required',
  noBinding: 'authz.no_binding',
  scopeTooNarrow: 'authz.scope_too_narrow',
  roleLacksAction: 'authz.role_lacks_action',
  granted: 'authz.granted',
  policyAllowed: 'policy.allowed',
  policyNotAllowlisted: 'policy.not_allowlisted',
  policyApprovalRequired: 'policy.approval_required',
  policyUnknownCheck: 'policy.unknown_check',
  policyWidening: 'policy.widening',
  policyLayerOrder: 'policy.layer_order',
  policyInvalid: 'policy.invalid',
  auditChainBroken: 'audit.chain_broken',
  budgetExceeded: 'budget.exceeded',
  budgetUnknownReservation: 'budget.unknown_reservation',
  identityUnauthenticated: 'identity.unauthenticated',
  identityDeprovisioned: 'identity.deprovisioned',
  identityNotFound: 'identity.not_found',
  identityUnsupportedCredential: 'identity.unsupported_credential',
} as const;
export type ReasonCode = (typeof REASON)[keyof typeof REASON];

/** An error whose `code` is the reason code, so a port in another language compares the same string. */
export class ContractError extends Error {
  readonly code: ReasonCode;
  constructor(code: ReasonCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'ContractError';
    this.code = code;
  }
}

export const isContractError = (e: unknown, code: ReasonCode): boolean => e instanceof ContractError && e.code === code;

export interface Decision { allow: boolean; reason: ReasonCode; detail?: string }

export type Layer = 'org' | 'team' | 'repo';
export type RiskClass = 'low' | 'medium' | 'high';
export type Period = 'day' | 'week' | 'month';
export type BudgetScope = 'org' | 'team' | 'factory' | 'bot' | 'action';
export interface BudgetLimit { scope: BudgetScope; id: string; usd: number; period: Period }

export interface PolicyFile {
  version: number;
  layer: Layer;
  name: string;
  models?: { allowed?: string[] };
  harnesses?: { allowed?: string[] };
  mcp?: { allowed_servers?: string[] };
  egress?: { allowed_hosts?: string[] };
  merge?: { auto_merge_risk?: RiskClass[] };
  approval?: { require_human?: Action[] };
  budgets?: BudgetLimit[];
}

export const POLICY_VERSION = 1;
export type Check = 'model' | 'harness' | 'mcp_server' | 'egress_host' | 'auto_merge' | 'action';
export interface PolicyRequest { check: Check; value: string; human_approved?: boolean }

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
export interface AuditQuery { actor?: string; action?: string; outcome?: Outcome; since?: string; until?: string; limit?: number }

export interface BudgetKey { scope: BudgetScope; id: string }
/** US dollars in millionths. */
export type Micros = number;
export interface Reservation { id: string; keys: BudgetKey[]; amount: Micros }
