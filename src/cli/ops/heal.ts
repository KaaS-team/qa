/**
 * `kaas-qa heal`: lists the locator heals a run proposed under `.kaas-qa/heal/<test>/` and applies the ones a person
 * accepts. A run never edits a committed spec on its own; this is the step that does, after review.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { STATE_DIR } from '../../runner/run.ts';

export interface PendingHeal {
  testId: string;
  /** Repo-relative path of heal.patch. */
  patch: string;
  /** Files the patch changes. */
  files: string[];
  reason: string;
}

interface Hunk {
  path: string;
  before: string[];
  after: string[];
}

const healRoot = (cwd: string) => join(cwd, STATE_DIR, 'heal');

/** Reads the one-hunk-per-file diffs that `unifiedDiff` writes. */
export function parsePatch(text: string): Hunk[] {
  const hunks: Hunk[] = [];
  let cur: Hunk | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('--- a/')) {
      cur = { path: line.slice(6), before: [], after: [] };
      hunks.push(cur);
    } else if (line.startsWith('+++ b/') || line.startsWith('@@ ') || !cur || line === '') {
      continue;
    } else if (line.startsWith(' ')) {
      cur.before.push(line.slice(1));
      cur.after.push(line.slice(1));
    } else if (line.startsWith('-')) cur.before.push(line.slice(1));
    else if (line.startsWith('+')) cur.after.push(line.slice(1));
  }
  return hunks;
}

function find(lines: string[], block: string[]): number[] {
  const at: number[] = [];
  for (let i = 0; i + block.length <= lines.length; i++) if (block.every((l, j) => lines[i + j] === l)) at.push(i);
  return at;
}

export function listHeals(cwd: string): PendingHeal[] {
  const root = healRoot(cwd);
  if (!existsSync(root)) return [];
  const out: PendingHeal[] = [];
  for (const d of readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const patch = join(root, d.name, 'heal.patch');
    if (!existsSync(patch)) continue;
    const body = join(root, d.name, 'pr-body.md');
    const why = existsSync(body) ? /^Why: (.*)$/m.exec(readFileSync(body, 'utf8'))?.[1] : undefined;
    out.push({
      testId: d.name,
      patch: relative(cwd, patch),
      files: [...new Set(parsePatch(readFileSync(patch, 'utf8')).map((h) => h.path))],
      reason: why ?? 'No reason recorded.',
    });
  }
  return out;
}

export interface ApplyResult {
  applied: string[];
  /** Already in the files, for example because the run compiled the healed spec itself. */
  already: string[];
  failed: { testId: string; message: string }[];
}

/**
 * Applies each pending heal, or the named ones. A heal applies whole or not at all. Applied and already-applied
 * heals are cleared; a failed one stays for a person to read.
 */
export function applyHeals(cwd: string, ids: string[] = []): ApplyResult {
  const pending = listHeals(cwd);
  const unknown = ids.filter((id) => !pending.some((p) => p.testId === id));
  if (unknown.length > 0) throw new Error(`No pending heal for: ${unknown.join(', ')}.`);
  const result: ApplyResult = { applied: [], already: [], failed: [] };
  const root = resolve(cwd);
  for (const heal of pending.filter((p) => ids.length === 0 || ids.includes(p.testId))) {
    const writes = new Map<string, string[]>();
    let state: 'applied' | 'already' | undefined;
    let message: string | undefined;
    for (const h of parsePatch(readFileSync(join(cwd, heal.patch), 'utf8'))) {
      const abs = resolve(root, h.path);
      if (!abs.startsWith(root + sep)) {
        message = `${h.path} is outside the project.`;
        break;
      }
      if (!existsSync(abs)) {
        message = `${h.path} does not exist.`;
        break;
      }
      const lines = writes.get(abs) ?? readFileSync(abs, 'utf8').split('\n');
      const old = find(lines, h.before);
      if (old.length === 1) {
        lines.splice(old[0] as number, h.before.length, ...h.after);
        writes.set(abs, lines);
        state = 'applied';
      } else if (find(lines, h.after).length === 1 && old.length === 0) {
        state ??= 'already';
      } else {
        message = `${h.path} changed since the heal was proposed, so the patch does not fit. Apply it by hand.`;
        break;
      }
    }
    if (message || !state) {
      result.failed.push({ testId: heal.testId, message: message ?? 'The patch is empty.' });
      continue;
    }
    for (const [abs, lines] of writes) writeFileSync(abs, lines.join('\n'));
    rmSync(join(healRoot(cwd), heal.testId), { recursive: true, force: true });
    result[state].push(heal.testId);
  }
  return result;
}
