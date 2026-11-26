/** Self-healing: when a compiled spec fails on a locator, ask the model for the new one and build a patch. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelClient } from '../runner/model.ts';
import { unifiedDiff } from './diff.ts';

export interface LocatorFailure {
  /** Repo-relative path of the compiled spec. */
  specPath: string;
  specSource: string;
  /** The plain-English step that failed. */
  step: string;
  /** The locator expression as written in the spec, for example `getByRole('button', { name: 'Save' })`. */
  brokenLocator: string;
  /** Accessibility or DOM snapshot of the page at the failure. */
  snapshot: string;
  /** Repo-relative path of the replay cache file holding the step, when there is one. */
  cachePath?: string;
  cacheSource?: string;
}

export interface HealPatch {
  specPath: string;
  newLocator: string;
  reason: string;
  specDiff: string;
  cachePath?: string;
  cacheDiff?: string;
  branch: string;
  prTitle: string;
  prBody: string;
}

export const HEAL_SCHEMA = {
  type: 'object',
  properties: { locator: { type: 'string' }, reason: { type: 'string' } },
  required: ['locator', 'reason'],
  additionalProperties: false,
};

export function healPrompt(f: LocatorFailure): string {
  return [
    'A Playwright locator no longer matches. Find the element the step means in the page snapshot.',
    `Step: ${f.step}`,
    `Broken locator: ${f.brokenLocator}`,
    'Reply with JSON: {"locator": "<one Playwright locator expression, same style as the broken one>", "reason": "<one sentence>"}.',
    'Snapshot:',
    f.snapshot,
  ].join('\n');
}

function count(haystack: string, needle: string): number {
  return needle === '' ? 0 : haystack.split(needle).length - 1;
}

function escapedJson(s: string): string {
  return JSON.stringify(s).slice(1, -1);
}

function parseReply(text: string): { locator: string; reason: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('heal: the model reply is not JSON');
  }
  const d = data as { locator?: unknown; reason?: unknown };
  if (typeof d.locator !== 'string' || typeof d.reason !== 'string') throw new Error('heal: the model reply has no locator');
  const locator = d.locator.trim();
  if (locator === '' || /[\n`]/.test(locator) || !/^[A-Za-z]+\(.*\)$/s.test(locator)) {
    throw new Error('heal: the model returned something that is not a locator expression');
  }
  return { locator, reason: d.reason.trim() };
}

export async function healLocator(model: ModelClient, f: LocatorFailure): Promise<HealPatch> {
  if (count(f.specSource, f.brokenLocator) !== 1) {
    throw new Error(`heal: expected the broken locator once in ${f.specPath}, found ${count(f.specSource, f.brokenLocator)}`);
  }
  const reply = await model.complete({ prompt: healPrompt(f), schema: HEAL_SCHEMA });
  const { locator, reason } = parseReply(reply.text);
  if (locator === f.brokenLocator) throw new Error('heal: the model returned the same locator');

  const specAfter = f.specSource.replace(f.brokenLocator, () => locator);
  const patch: HealPatch = {
    specPath: f.specPath,
    newLocator: locator,
    reason,
    specDiff: unifiedDiff(f.specPath, f.specSource, specAfter),
    branch: `kaas-qa/heal-${f.specPath.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase()}`,
    prTitle: `Heal ${f.specPath}: ${f.step}`,
    prBody: '',
  };
  if (f.cachePath !== undefined && f.cacheSource !== undefined) {
    const oldText = escapedJson(f.brokenLocator);
    if (f.cacheSource.includes(oldText)) {
      const cacheAfter = f.cacheSource.split(oldText).join(escapedJson(locator));
      patch.cachePath = f.cachePath;
      patch.cacheDiff = unifiedDiff(f.cachePath, f.cacheSource, cacheAfter);
    }
  }
  patch.prBody = [
    `Healed a drifted locator in \`${f.specPath}\`.`,
    '',
    `Step: ${f.step}`,
    `Old: \`${f.brokenLocator}\``,
    `New: \`${locator}\``,
    `Why: ${reason}`,
    '',
    patch.cacheDiff ? 'The replay cache entry is patched to match.' : 'No replay cache entry held the old locator.',
    'Review the diff. Merge only if the new locator points at the element the step means.',
    '',
  ].join('\n');
  return patch;
}

/** Writes heal.patch and pr-body.md under dir. Returns the `gh` arguments that open the PR. */
export function writeHealArtifacts(dir: string, patch: HealPatch): { patchFile: string; bodyFile: string; ghArgs: string[] } {
  mkdirSync(dir, { recursive: true });
  const patchFile = join(dir, 'heal.patch');
  const bodyFile = join(dir, 'pr-body.md');
  writeFileSync(patchFile, patch.specDiff + (patch.cacheDiff ?? ''));
  writeFileSync(bodyFile, patch.prBody);
  return {
    patchFile,
    bodyFile,
    ghArgs: ['pr', 'create', '--title', patch.prTitle, '--body-file', bodyFile, '--head', patch.branch],
  };
}
