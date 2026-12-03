// Every library under src/ is reached from a command or an MCP tool, so nothing is built and never called.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;
const src = join(root, 'src');

/** Libraries that may stay unwired, each with the reason. Starts empty: wire a library or say why here. */
const ALLOW: Record<string, string> = {};

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;

function entryPoints(): string[] {
  const dirs = [join(src, 'cli', 'commands'), join(src, 'mcp', 'tools')];
  return dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.ts')).map((f) => join(d, f)));
}

/** Every source file reached from the commands and tools, through static and dynamic relative imports. */
function reachable(): Set<string> {
  const seen = new Set<string>();
  const queue = entryPoints();
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file) || !existsSync(file) || !file.endsWith('.ts')) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) queue.push(resolve(dirname(file), m[1] as string));
  }
  return seen;
}

function libraries(): string[] {
  return readdirSync(src).filter((d) => statSync(join(src, d)).isDirectory()).sort();
}

test('the import walk finds commands, tools and what they load lazily', () => {
  const seen = reachable();
  assert.ok(entryPoints().length > 10);
  // run.ts loads the runner with a dynamic import.
  assert.ok(seen.has(join(src, 'runner', 'run.ts')));
  assert.ok(seen.has(join(src, 'cli', 'commands', 'run.ts')));
});

test('every library under src/ is imported by a command or an MCP tool', () => {
  const seen = [...reachable()].map((f) => relative(src, f));
  const unwired = libraries().filter((lib) => !seen.some((f) => f.startsWith(`${lib}/`)) && !(lib in ALLOW));
  assert.deepEqual(unwired, [], `Not imported by any command or MCP tool: ${unwired.join(', ')}. Wire it in, or add it to ALLOW in test/structure.test.ts with a reason.`);
});

test('the allowlist names only real libraries that are still unwired', () => {
  const seen = [...reachable()].map((f) => relative(src, f));
  for (const [lib, why] of Object.entries(ALLOW)) {
    assert.ok(libraries().includes(lib), `${lib} is not a library under src/`);
    assert.ok(why.trim().length > 0, `${lib} needs a reason`);
    assert.ok(!seen.some((f) => f.startsWith(`${lib}/`)), `${lib} is wired now; remove it from ALLOW`);
  }
});

test('nothing offers an @kaas-qa comment command, because nothing reads pull request comments', () => {
  const walk = (p: string): string[] => (statSync(p).isDirectory() ? readdirSync(p).flatMap((f) => walk(join(p, f))) : [p]);
  const offered = ['src', 'skills', 'docs', 'README.md'].flatMap((p) => walk(join(root, p))).filter((f) => /@kaas-qa(?![-/\w])|\bmentions? (?:commands?|handling)\b|@kaas-qa mentions/i.test(readFileSync(f, 'utf8')));
  assert.deepEqual(offered.map((f) => relative(root, f)), [], 'Add the command that reads the comment and does what the reply says, then change this test.');
});
