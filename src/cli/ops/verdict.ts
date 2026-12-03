/**
 * `kaas-qa verdict`: the verdict.v1 for the flows a local diff reaches, from the repo's `*.qa.md` tests and the latest
 * local run. Nothing is posted; `kaas-qa pr` is the CI twin that posts a check.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { validate } from '../../contracts/index.ts';
import { buildVerdict } from '../../pr/index.ts';
import { loadInputs, type InputOptions } from '../../pr/run.ts';
import type { VerdictResult } from '../../pr/verdict.ts';
import { changedFiles, resolveSha } from '../../pr/diff.ts';

export interface VerdictOptions extends InputOptions {
  base: string;
  head?: string;
  repo: string;
  number: number;
  /** Where to write verdict.json. Absent means do not write. */
  outPath?: string;
}

export function computeVerdict(o: VerdictOptions): VerdictResult {
  if (!/^[^/\s]+\/[^/\s]+$/.test(o.repo)) throw new Error('repo must be owner/name.');
  if (!Number.isInteger(o.number) || o.number < 1) throw new Error('number must be a pull request number.');
  const head = o.head ?? 'HEAD';
  const files = changedFiles(o.base, head, o.cwd);
  const { tests, run, knowledge, evidence } = loadInputs(o);

  const headSha = resolveSha(head, o.cwd);
  const result = buildVerdict({
    pr: { repo: o.repo, number: o.number, head_sha: headSha, base_sha: resolveSha(o.base, o.cwd) },
    runId: run?.id ?? `local-${headSha.slice(0, 7)}`,
    files,
    tests,
    knowledge,
    run,
    evidence,
  });
  const errors = validate('verdict.v1', result.verdict);
  if (errors.length > 0) throw new Error(`Internal error: verdict invalid: ${errors.join('; ')}`);
  if (o.outPath) {
    const out = resolve(o.cwd, o.outPath);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(result.verdict, null, 2)}\n`);
  }
  return result;
}
