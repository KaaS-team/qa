/**
 * GET /api/v1/security: security and accessibility findings, worst first, with counts by severity per mode.
 * `?mode=security|a11y` keeps one mode, `?run=` one run, `?status=all` adds resolved and ignored findings.
 */
import type { FindingV1 } from '../../../contracts/index.ts';
import { readFindings } from '../../../modes/findings.ts';
import type { ApiResult, ApiRoute } from '../types.ts';
import { SAFE_RUN } from './load.ts';

export const SECURITY_MODES = ['security', 'a11y'] as const;
export type SecurityMode = (typeof SECURITY_MODES)[number];
export const SEVERITIES = ['critical', 'major', 'minor', 'info'] as const;
type Severity = (typeof SEVERITIES)[number];

export type SeverityCounts = Record<Severity, number>;

export interface SecurityView {
  modes: SecurityMode[];
  counts: Record<SecurityMode, SeverityCounts>;
  findings: FindingV1[];
}

const zero = (): SeverityCounts => ({ critical: 0, major: 0, minor: 0, info: 0 });
const rank = (s: string) => SEVERITIES.indexOf(s as Severity);

/** Filters and sorts findings: severity, then mode, then title. Pure, so the route stays a thin wrapper. */
export function securityView(all: FindingV1[], o: { mode?: SecurityMode; status?: 'open' | 'all' } = {}): SecurityView {
  const modes = o.mode ? [o.mode] : [...SECURITY_MODES];
  const findings = all
    .filter((f) => (modes as string[]).includes(f.mode))
    .filter((f) => o.status === 'all' || (f.status ?? 'open') === 'open')
    .sort((a, b) => rank(a.severity) - rank(b.severity) || a.mode.localeCompare(b.mode) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const counts = { security: zero(), a11y: zero() };
  for (const f of findings) counts[f.mode as SecurityMode][f.severity]++;
  return { modes, counts, findings };
}

const bad = (error: string): ApiResult => ({ status: 400, body: { error } });

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/security',
  scope: 'run.read',
  handler({ store, query }) {
    const mode = query.get('mode') ?? undefined;
    if (mode !== undefined && !(SECURITY_MODES as readonly string[]).includes(mode)) return bad('mode must be security or a11y.');
    const status = query.get('status') ?? 'open';
    if (status !== 'open' && status !== 'all') return bad('status must be open or all.');
    const run = query.get('run') ?? undefined;
    if (run !== undefined && !SAFE_RUN.test(run)) return bad('Bad run id.');
    return { body: securityView(readFindings(store.root, run), { mode: mode as SecurityMode | undefined, status }) };
  },
};
export default route;
