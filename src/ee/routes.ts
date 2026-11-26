/**
 * The route tables. Each route names the action it needs; the guard authenticates every request
 * first and then asks the authorizer. A path in no table is not public: it needs `settings.write`,
 * so a route added without a rule is admin-only until it is listed here.
 */
import type { Action } from './contract.ts';

/** `scim` routes carry their own provisioning bearer token; `public` ones only start a sign-in. */
export type Need = Action | 'authenticated' | 'public' | 'scim';

export interface RouteRule {
  method: 'GET' | 'POST';
  /** Matches the URL path. */
  pattern: RegExp;
  need: Need;
  /** A concrete path the structural test requests. */
  example: string;
}

const seg = '[^/]+';

export const DASHBOARD_ROUTES: readonly RouteRule[] = [
  // Sign-in and sign-out are the only public routes; they exist to establish a session.
  { method: 'GET', pattern: /^\/auth\/login$/, need: 'public', example: '/auth/login' },
  { method: 'GET', pattern: /^\/auth\/callback$/, need: 'public', example: '/auth/callback' },
  { method: 'POST', pattern: /^\/auth\/saml\/acs$/, need: 'public', example: '/auth/saml/acs' },
  { method: 'POST', pattern: /^\/auth\/logout$/, need: 'authenticated', example: '/auth/logout' },
  { method: 'GET', pattern: /^\/$/, need: 'run.read', example: '/' },
  { method: 'GET', pattern: /^\/runs$/, need: 'run.read', example: '/runs' },
  { method: 'GET', pattern: new RegExp(`^/runs/${seg}$`), need: 'run.read', example: '/runs/r1' },
  { method: 'GET', pattern: new RegExp(`^/runs/${seg}/cases/${seg}$`), need: 'run.read', example: '/runs/r1/cases/t1' },
  { method: 'GET', pattern: new RegExp(`^/runs/${seg}/cases/${seg}/captions\\.vtt$`), need: 'run.read', example: '/runs/r1/cases/t1/captions.vtt' },
  { method: 'GET', pattern: /^\/cases$/, need: 'run.read', example: '/cases' },
  { method: 'GET', pattern: /^\/cases\/new$/, need: 'run.read', example: '/cases/new' },
  { method: 'GET', pattern: new RegExp(`^/cases/${seg}$`), need: 'run.read', example: '/cases/t1' },
  { method: 'POST', pattern: /^\/cases\/new$/, need: 'run.start', example: '/cases/new' },
  { method: 'POST', pattern: new RegExp(`^/cases/${seg}/run$`), need: 'run.start', example: '/cases/t1/run' },
  { method: 'GET', pattern: /^\/issues$/, need: 'run.read', example: '/issues' },
  { method: 'GET', pattern: new RegExp(`^/issues/${seg}$`), need: 'run.read', example: '/issues/i1' },
  { method: 'GET', pattern: new RegExp(`^/issues/${seg}/file$`), need: 'run.read', example: '/issues/i1/file' },
  { method: 'GET', pattern: /^\/prs$/, need: 'run.read', example: '/prs' },
  { method: 'GET', pattern: new RegExp(`^/prs/${seg}$`), need: 'run.read', example: '/prs/1' },
  { method: 'GET', pattern: /^\/coverage$/, need: 'run.read', example: '/coverage' },
  { method: 'GET', pattern: /^\/schedules$/, need: 'run.read', example: '/schedules' },
  { method: 'GET', pattern: /^\/schedules\/new$/, need: 'run.read', example: '/schedules/new' },
  { method: 'GET', pattern: new RegExp(`^/schedules/${seg}$`), need: 'run.read', example: '/schedules/s1' },
  // A schedule starts runs, so creating or changing one needs run.start.
  { method: 'POST', pattern: /^\/schedules$/, need: 'run.start', example: '/schedules' },
  { method: 'POST', pattern: new RegExp(`^/schedules/${seg}/${seg}$`), need: 'run.start', example: '/schedules/s1/pause' },
  { method: 'GET', pattern: /^\/map$/, need: 'run.read', example: '/map' },
  // Setup holds app logins and the test inbox, so reading it is as guarded as changing it.
  { method: 'GET', pattern: /^\/setup$/, need: 'settings.write', example: '/setup' },
  { method: 'GET', pattern: /^\/setup\/(app|environments|logins|inbox)$/, need: 'settings.write', example: '/setup/logins' },
  { method: 'POST', pattern: new RegExp(`^/setup/(app|environments|logins|inbox)(/${seg}/remove|/remove)?$`), need: 'settings.write', example: '/setup/app' },
  { method: 'GET', pattern: /^\/files$/, need: 'run.read', example: '/files?run=r1&test=t1&path=x.png' },
  { method: 'GET', pattern: new RegExp(`^/_ui/${seg}$`), need: 'run.read', example: '/_ui/ui.css' },
  { method: 'GET', pattern: /^\/admin\/users$/, need: 'admin.users', example: '/admin/users' },
  { method: 'GET', pattern: /^\/admin\/roles$/, need: 'policy.read', example: '/admin/roles' },
  { method: 'GET', pattern: /^\/admin\/audit$/, need: 'audit.read', example: '/admin/audit' },
  { method: 'GET', pattern: /^\/admin\/audit\/export$/, need: 'audit.export', example: '/admin/audit/export' },
  { method: 'GET', pattern: /^\/scim\/v2\/Users$/, need: 'scim', example: '/scim/v2/Users' },
  { method: 'POST', pattern: /^\/scim\/v2\/Users$/, need: 'scim', example: '/scim/v2/Users' },
  { method: 'GET', pattern: new RegExp(`^/scim/v2/Users/${seg}$`), need: 'scim', example: '/scim/v2/Users/u1' },
  { method: 'GET', pattern: /^\/scim\/v2\/Groups$/, need: 'scim', example: '/scim/v2/Groups' },
  { method: 'POST', pattern: /^\/scim\/v2\/Groups$/, need: 'scim', example: '/scim/v2/Groups' },
  { method: 'GET', pattern: new RegExp(`^/scim/v2/Groups/${seg}$`), need: 'scim', example: '/scim/v2/Groups/g1' },
  { method: 'GET', pattern: /^\/scim\/v2\/ServiceProviderConfig$/, need: 'scim', example: '/scim/v2/ServiceProviderConfig' },
];

/** What a request for this path needs. A HEAD is a GET. Unlisted paths need `settings.write`. */
export function needFor(rules: readonly RouteRule[], method: string, path: string): Need {
  const m = method === 'HEAD' ? 'GET' : method;
  return rules.find((r) => r.method === m && r.pattern.test(path))?.need ?? 'settings.write';
}

/**
 * The action an MCP tool needs. A read tool needs run.read; a write tool needs run.start unless it
 * is listed here. A tool that starts model or browser work is also spend-gated (SPEND_TOOLS).
 */
export const MCP_TOOL_ACTIONS: Readonly<Record<string, Action>> = {
  'runs-cancel': 'run.cancel',
  'runs-rerun': 'run.retry',
  'rules-set': 'policy.edit',
  'plans-set': 'policy.edit',
};

export const SPEND_TOOLS: ReadonlySet<string> = new Set(['run', 'runs-start', 'runs-rerun', 'explore', 'heal', 'compile']);

export function actionForTool(tool: { name: string; scope?: 'read' | 'write' }): Action {
  return MCP_TOOL_ACTIONS[tool.name] ?? (tool.scope === 'read' ? 'run.read' : 'run.start');
}
