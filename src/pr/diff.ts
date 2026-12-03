/** Reads the changed files of a diff and classifies them as docs, tests or code. */
import { execFileSync } from 'node:child_process';

export type DiffKind = 'empty' | 'docs' | 'tests' | 'code';

const DOC_EXT = /\.(md|mdx|txt|rst|adoc)$/i;
const DOC_DIRS = /^(docs?|\.github\/ISSUE_TEMPLATE)\//i;
const DOC_FILES = /^(license|licence|notice|changelog|authors|codeowners|third_party_notices)(\.[a-z]+)?$/i;
const TEST_PATH = /(^|\/)(tests?|__tests__|e2e|qa|spec|cypress|playwright)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;

export function isDocFile(path: string): boolean {
  const name = path.split('/').pop() ?? path;
  return DOC_EXT.test(path) || DOC_DIRS.test(path) || DOC_FILES.test(name);
}

export function isTestFile(path: string): boolean {
  return TEST_PATH.test(path);
}

/** Docs-only and test-only diffs have no user-visible change to verify. A mix of the two is also skipped. */
export function classifyDiff(files: string[]): DiffKind {
  if (files.length === 0) return 'empty';
  if (files.every(isDocFile)) return 'docs';
  if (files.every((f) => isDocFile(f) || isTestFile(f))) return 'tests';
  return 'code';
}

/** Runs git with its output captured, so a git failure becomes one short message instead of git's own usage text. */
function git(args: string[], cwd: string, failure: string): string {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const stderr = String((e as { stderr?: unknown }).stderr ?? '');
    throw new Error(/not a git repository/i.test(stderr) ? 'This folder is not a git repository. Run it from your repo.' : failure);
  }
}

/** Changed paths between two refs, using the merge base as `git diff base...head` does. */
export function changedFiles(base: string, head: string, cwd: string): string[] {
  const out = git(['diff', '--name-only', `${base}...${head}`], cwd, `git could not compare ${base} and ${head}. Check that both refs exist here.`);
  return out.split('\n').map((l) => l.trim()).filter(Boolean);
}

export function resolveSha(ref: string, cwd: string): string {
  return git(['rev-parse', ref], cwd, `git could not find ${ref}. Check that it exists here.`).trim();
}
