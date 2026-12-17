/**
 * The one place findings are stored: `.kaas-qa/findings/<run>/<id>.json`, one finding.v1 each. Every mode writes
 * through here, so titles are scrubbed once and the issues, digest and web app read one list.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validate, type FindingV1 } from '../contracts/index.ts';
import { redactText } from '../redact/index.ts';

const DIR = join('.kaas-qa', 'findings');
const SAFE = /^[A-Za-z0-9._-]+$/;

/** Validates, scrubs title, detail and location.url, and writes each finding. Returns the written paths. */
export function writeFindings(cwd: string, findings: FindingV1[]): string[] {
  const out: string[] = [];
  for (const raw of findings) {
    const f: FindingV1 = { ...raw, title: redactText(raw.title), ...(raw.detail ? { detail: redactText(raw.detail) } : {}),
      ...(raw.location?.url ? { location: { ...raw.location, url: redactText(raw.location.url) } } : {}) };
    const errors = validate('finding.v1', f);
    if (errors.length) throw new Error(`finding ${f.id}: ${errors.join('; ')}`);
    if (!SAFE.test(f.run_id) || !SAFE.test(f.id)) throw new Error(`finding ${f.id}: run_id and id must be file-safe`);
    const dir = join(cwd, DIR, f.run_id);
    mkdirSync(dir, { recursive: true });
    const p = join(dir, `${f.id}.json`);
    writeFileSync(p, JSON.stringify(f, null, 2) + '\n');
    out.push(p);
  }
  return out;
}

/** Every stored finding, or one run's. Files that fail the schema are skipped, never thrown. */
export function readFindings(cwd: string, runId?: string): FindingV1[] {
  const root = join(cwd, DIR);
  if (!existsSync(root)) return [];
  const runs = runId ? [runId] : readdirSync(root).sort();
  const out: FindingV1[] = [];
  for (const run of runs) {
    if (!SAFE.test(run) || run === '.' || run === '..') continue;
    const dir = join(root, run);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      try {
        const f = JSON.parse(readFileSync(join(dir, file), 'utf8')) as unknown;
        if (validate('finding.v1', f).length === 0) out.push(f as FindingV1);
      } catch {
        continue;
      }
    }
  }
  return out;
}
