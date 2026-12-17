/**
 * The security and a11y page's view model over /api/v1/security: severity order, tones, grouping and the filter.
 * Pure, with no DOM, so node:test checks it and the browser script only draws.
 */

export const SEVERITIES = ['critical', 'major', 'minor', 'info'] as const;
export type Severity = (typeof SEVERITIES)[number];
export type Mode = 'security' | 'a11y';
export type Filter = 'all' | Mode;

export interface Finding {
  id: string;
  run_id: string;
  mode: string;
  kind: string;
  severity: Severity;
  title: string;
  detail?: string;
  location?: { url?: string; endpoint?: string; screen?: string; test_id?: string; step?: number };
  status?: 'open' | 'resolved' | 'ignored';
}

export type Counts = Record<Severity, number>;

export interface SecurityData {
  modes: Mode[];
  counts: Record<Mode, Counts>;
  findings: Finding[];
}

export const MODE_LABEL: Record<Mode, string> = { security: 'Security', a11y: 'Accessibility' };

export const SEVERITY_LABEL: Record<Severity, string> = { critical: 'Critical', major: 'Major', minor: 'Minor', info: 'Info' };

/** Chip tone per severity, from the vendored ui/Chip tones. */
export function severityTone(s: Severity): 'bad' | 'warn' | 'info' | 'mute' {
  return ({ critical: 'bad', major: 'warn', minor: 'info', info: 'mute' } as const)[s];
}

/** Counts for the filter: one mode's, or both summed. */
export function countsFor(data: Pick<SecurityData, 'counts'>, filter: Filter): Counts {
  const out: Counts = { critical: 0, major: 0, minor: 0, info: 0 };
  const modes: Mode[] = filter === 'all' ? ['security', 'a11y'] : [filter];
  for (const m of modes) for (const s of SEVERITIES) out[s] += data.counts[m]?.[s] ?? 0;
  return out;
}

/** Findings grouped by severity, worst first, keeping only non-empty groups and the filter's mode. */
export function groupBySeverity(findings: Finding[], filter: Filter = 'all'): { severity: Severity; findings: Finding[] }[] {
  const kept = filter === 'all' ? findings : findings.filter((f) => f.mode === filter);
  return SEVERITIES.map((severity) => ({ severity, findings: kept.filter((f) => f.severity === severity) })).filter((g) => g.findings.length > 0);
}

/** Where a finding was seen, in one line. */
export function whereOf(f: Pick<Finding, 'location'>): string {
  const l = f.location ?? {};
  return l.url ?? l.endpoint ?? l.screen ?? l.test_id ?? '';
}

/** Reads `?mode=` from a location search string; anything unknown is all. */
export function filterFromSearch(search: string): Filter {
  const m = new URLSearchParams(search).get('mode');
  return m === 'security' || m === 'a11y' ? m : 'all';
}
