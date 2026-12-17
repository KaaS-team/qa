/**
 * Security smoke test: the ZAP baseline scan. Passive only, so it never sends attack traffic. It is not a pentest.
 * The target must be listed in `security.allowed_targets` of kaas-qa.config.json, or the scan is refused.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { ToolMissing, resolveTool, runTool, writeFindings } from '../modes/index.ts';
import { NetRefused, type AllowEntry, type Resolver } from '../net/index.ts';
import { redactText } from '../redact/index.ts';
import { CONFIG_FILE, STATE_DIR } from '../runner/run.ts';
import { assertResolvedTarget } from './target.ts';

export const ZAP_IMAGE = 'ghcr.io/zaproxy/zaproxy:stable';

export class TargetRefused extends Error {}

/** ZAP risk code to finding severity: High is critical, Medium major, Low minor, Informational info. */
const SEVERITY: Record<string, FindingV1['severity']> = { '3': 'critical', '2': 'major', '1': 'minor', '0': 'info' };

/** Allowed targets from config. Raw read, so a bad `security` block never breaks other commands. */
export function allowedTargets(cwd: string): AllowEntry[] {
  const p = join(cwd, CONFIG_FILE);
  if (!existsSync(p)) return [];
  let cfg: unknown;
  try {
    cfg = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    throw new Error(`${CONFIG_FILE} is not valid JSON.`);
  }
  const list = (cfg as { security?: { allowed_targets?: unknown } }).security?.allowed_targets;
  return Array.isArray(list) ? list.filter((x): x is AllowEntry => typeof x === 'string' || (typeof x === 'object' && x !== null && typeof (x as { host?: unknown }).host === 'string')) : [];
}

function parseTarget(target: string): URL {
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    throw new TargetRefused(`Target ${JSON.stringify(target)} is not a valid URL.`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new TargetRefused('Target must be an http or https URL.');
  return u;
}

/** Throws TargetRefused unless the target's origin (or bare host) is in the allowlist. Returns the URL. */
export function assertAllowed(target: string, allowed: AllowEntry[]): URL {
  const u = parseTarget(target);
  const ok = allowed.some((entry) => {
    const a = typeof entry === 'string' ? entry : entry.host;
    try {
      return new URL(a).origin === u.origin;
    } catch {
      return a === u.host || a === u.hostname;
    }
  });
  if (!ok) {
    throw new TargetRefused(
      `Target ${u.origin} is not allowlisted. Add it to security.allowed_targets in ${CONFIG_FILE} if you own it.`,
    );
  }
  return u;
}

interface ZapAlert {
  pluginid?: string;
  alertRef?: string;
  alert?: string;
  name?: string;
  riskcode?: string | number;
  riskdesc?: string;
  desc?: string;
  solution?: string;
  instances?: { uri?: string; method?: string }[];
}

const plain = (s: string) => s.replace(/<[^>]*>/g, '').trim();

/** Turns a ZAP JSON report into findings. The same alert on the same site keeps the same fingerprint. */
export function findingsFromReport(report: unknown, runId: string, evidenceRef: string): FindingV1[] {
  const sites = (report as { site?: { alerts?: ZapAlert[] }[] })?.site;
  if (!Array.isArray(sites)) throw new Error('Not a ZAP JSON report: no "site" list.');
  const out: FindingV1[] = [];
  const seen = new Set<string>();
  for (const site of sites) {
    for (const a of site.alerts ?? []) {
      const name = a.name ?? a.alert ?? 'ZAP alert';
      const ref = String(a.alertRef ?? a.pluginid ?? name);
      const risk = String(a.riskcode ?? (a.riskdesc ?? '').match(/^\w+/)?.[0] ?? '0');
      const sev = SEVERITY[risk] ?? SEVERITY[{ high: '3', medium: '2', low: '1' }[risk.toLowerCase()] ?? '0']!;
      const uri = a.instances?.[0]?.uri;
      const fingerprint = `security:${ref}:${uri ? new URL(uri, 'http://x').origin : name}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const n = a.instances?.length ?? 0;
      const detail = [a.desc && plain(a.desc), a.solution && `Fix: ${plain(a.solution)}`, n > 1 && `${n} places affected.`]
        .filter(Boolean)
        .join('\n');
      out.push({
        schema: 'finding.v1',
        id: `zap-${ref}-${out.length + 1}`.replace(/[^A-Za-z0-9._-]/g, '-'),
        run_id: runId,
        mode: 'security',
        kind: 'zap-alert',
        severity: sev,
        title: name,
        ...(detail ? { detail } : {}),
        fingerprint,
        ...(uri ? { location: { url: uri } } : {}),
        evidence_refs: [evidenceRef],
      });
    }
  }
  return out;
}

function findOnPath(bin: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir && existsSync(join(dir, bin))) return join(dir, bin);
  }
  return undefined;
}

export interface SecurityResult {
  runId: string;
  findings: FindingV1[];
  report: string;
}

/** Runs the passive baseline scan against an allowlisted target and writes findings. */
export async function runSecurity(o: {
  cwd: string;
  target: string;
  runId?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Resolves host names for the net guard. Tests pass a fake; the default is real DNS. */
  resolver?: Resolver;
}): Promise<SecurityResult> {
  const env = o.env ?? process.env;
  const allowed = allowedTargets(o.cwd);
  assertAllowed(o.target, allowed);
  let u: URL;
  try {
    u = await assertResolvedTarget(o.target, allowed, o.resolver);
  } catch (e) {
    if (e instanceof NetRefused) throw new TargetRefused(e.message);
    throw e;
  }
  const runId = o.runId ?? `security-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const work = mkdtempSync(join(tmpdir(), 'kaas-qa-zap-'));
  chmodSync(work, 0o777); // the ZAP container user must be able to write its report here
  // Baseline only: no -a (alpha rules) and nothing active. -J writes the JSON report.
  const scan = ['-t', u.href, '-J', 'report.json', '-I'];
  let res;
  try {
    res = await runTool(resolveTool('zap', env), scan, { cwd: work, env, timeoutMs: o.timeoutMs });
  } catch (e) {
    if (!(e instanceof ToolMissing)) throw e;
    const docker = findOnPath('docker', env);
    if (!docker) throw new ToolMissing('zap');
    res = await runTool(docker, ['run', '--rm', '-v', `${work}:/zap/wrk:rw`, ZAP_IMAGE, 'zap-baseline.py', ...scan], {
      env,
      timeoutMs: o.timeoutMs,
    });
  }
  if (res.timedOut) throw new Error('ZAP baseline scan timed out.');
  const file = join(work, 'report.json');
  // ZAP exits 0 clean, 1 failures, 2 warnings; those still write a report. Anything else without one is an error.
  if (!existsSync(file)) throw new Error(`ZAP wrote no report (exit ${res.code}). ${redactText(res.stderr.slice(-400))}`);
  const raw = readFileSync(file, 'utf8');
  const dir = join(STATE_DIR, 'security', runId);
  mkdirSync(join(o.cwd, dir), { recursive: true });
  const ref = join(dir, 'zap-report.json');
  writeFileSync(join(o.cwd, ref), redactText(raw)); // reports can echo response bodies; scrub before storage
  const findings = findingsFromReport(JSON.parse(raw), runId, ref);
  writeFindings(o.cwd, findings);
  return { runId, findings, report: ref };
}

