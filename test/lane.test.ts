// The lane fence and the ticket pool it reads. Twenty cloud lanes run at once, so two tickets may own the same
// path only when one depends on the other, and no ticket owns a file Ticket 0 holds for everyone.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { TICKETS, ancestors, globToRegex, loadTickets, mayOverlap, outside, parseTicket } from '../scripts/check-lane.ts';

test('globs: ** crosses folders, * does not, braces pick one', () => {
  assert.ok(globToRegex('src/load/**').test('src/load/k6/script.ts'));
  assert.ok(globToRegex('src/mobile/driver*').test('src/mobile/driver-mcp.ts'));
  assert.ok(!globToRegex('src/mobile/driver*').test('src/mobile/x/driver.ts'));
  assert.ok(globToRegex('src/{cli/commands,mcp/tools}/load.ts').test('src/mcp/tools/load.ts'));
  assert.ok(globToRegex('web/**').test('web/package.json'));
});

test('overlap is judged conservatively from the literal prefix', () => {
  assert.ok(!mayOverlap('src/mobile/driver*', 'src/mobile/compile*'));
  assert.ok(mayOverlap('web/**', 'web/src/pages/runs/**'));
  assert.ok(mayOverlap('src/load/**', 'src/load/k6.ts'));
  assert.ok(!mayOverlap('test/load*.test.ts', 'test/lane.test.ts'));
});

test('the fence names every changed path the ticket does not own', () => {
  const t = parseTicket('---\nid: A08\ntitle: x\nwave: A\nmodel: sonnet\ndepends: []\nowns:\n  - src/load/**\n  - test/load*.test.ts\n---\nbody\n');
  assert.deepEqual(t.owns, ['src/load/**', 'test/load*.test.ts']);
  assert.deepEqual(outside(t, ['src/load/run.ts', 'test/load.test.ts', 'package.json']), ['package.json']);
  const wf = parseTicket('---\nid: A05\ntitle: x\nwave: A\nmodel: sonnet\ndepends: []\nowns:\n  - .github/workflows/mobile.yml\n---\nbody\n');
  assert.deepEqual(outside(wf, ['ci/workflows/mobile.yml', 'ci/workflows/load.yml']), ['ci/workflows/load.yml'], 'a staged workflow counts as its real path');
});

const tickets = loadTickets();
const byId = new Map(tickets.map((t) => [t.id, t]));
// Held by Ticket 0 or by the docs and release tickets, so lanes never collide on them.
const SHARED = ['schemas/x.json', 'src/contracts/x.ts', '.agents/repo.json', '.github/workflows/check.yml', 'scripts/check-lane.ts', 'src/modes/tool.ts', 'docs/agentic-qa/tickets/A01.md', 'src/cli/registry.ts'];
const HELD = { 'README.md': ['B16'], 'CHANGELOG.md': ['B20'], 'package.json': ['B20'], 'package-lock.json': ['B20'], 'test/parity.test.ts': ['B16'] } as Record<string, string[]>;

test('the pool: 44 planned tickets plus F fix tickets, unique ids, known models, real dependencies, no cycles', () => {
  // Waves A and B are the planned 44. Wave F holds fix tickets filed by review or the nightly gate.
  assert.equal(tickets.filter((t) => t.wave !== 'F').length, 44);
  assert.equal(byId.size, tickets.length, 'duplicate ticket id');
  for (const t of tickets) {
    assert.match(t.id, /^[ABF]\d{2}$/);
    assert.ok(t.title, `${t.id} has no title`);
    assert.equal(t.wave, t.id[0], `${t.id} wave`);
    assert.ok(['opus', 'sonnet'].includes(t.model), `${t.id} model ${t.model}`);
    assert.ok(t.owns.length > 0, `${t.id} owns nothing`);
    for (const d of t.depends) assert.ok(byId.has(d), `${t.id} depends on unknown ${d}`);
    assert.ok(!ancestors(t.id, byId).has(t.id), `${t.id} depends on itself`);
    if (t.wave === 'A') assert.deepEqual(t.depends, [], `${t.id} is wave A but has dependencies`);
  }
});

test('every ticket names what to read first and how its acceptance is checked', () => {
  for (const f of readdirSync(TICKETS).filter((f) => f.endsWith('.md'))) {
    const text = readFileSync(join(TICKETS, f), 'utf8');
    assert.equal(f, `${parseTicket(text).id}.md`);
    assert.match(text, /\n## Read first\n/, `${f} has no Read first`);
    assert.match(text, /\n## Acceptance\n/, `${f} has no Acceptance`);
  }
});

test('every Read first path exists now, or a ticket this one depends on creates it', () => {
  const missing: string[] = [];
  for (const f of readdirSync(TICKETS).filter((f) => f.endsWith('.md'))) {
    const text = readFileSync(join(TICKETS, f), 'utf8');
    const t = parseTicket(text);
    const section = text.split('\n## Read first\n')[1]?.split('\n## ')[0] ?? '';
    const ups = [...ancestors(t.id, byId)].map((id) => byId.get(id)!);
    for (const m of section.matchAll(/^- `([^`]+)`$/gm)) {
      const p = m[1]!;
      if (existsSync(p) || ups.some((u) => outside(u, [p]).length === 0)) continue;
      missing.push(`${t.id}: ${p}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('two tickets share a path only when one depends on the other', () => {
  for (const a of tickets) {
    for (const b of tickets) {
      if (a.id >= b.id || ancestors(a.id, byId).has(b.id) || ancestors(b.id, byId).has(a.id)) continue;
      for (const ga of a.owns) for (const gb of b.owns) assert.ok(!mayOverlap(ga, gb), `${a.id} ${ga} overlaps ${b.id} ${gb}`);
    }
  }
});

test('no ticket owns a shared file, and held docs go only to their tickets', () => {
  for (const t of tickets) {
    for (const p of SHARED) assert.deepEqual(outside(t, [p]), [p], `${t.id} owns shared ${p}`);
    for (const [p, ids] of Object.entries(HELD)) if (!ids.includes(t.id)) assert.deepEqual(outside(t, [p]), [p], `${t.id} owns held ${p}`);
  }
});

// A branch name or PR text is attacker-chosen. Inside run it becomes shell code; through env it stays a string.
const UNSAFE = /\$\{\{[^}]*(github\.(head_ref|base_ref|event\.)|inputs\.)/;

export function unsafeRunLines(file: string, text: string): string[] {
  const bad: string[] = [];
  let runIndent = -1;
  for (const [i, line] of text.split('\n').entries()) {
    const indent = line.search(/\S/);
    if (runIndent >= 0 && indent >= 0 && indent <= runIndent) runIndent = -1;
    const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line);
    if (m) runIndent = (m[1] ?? '').length;
    const body = m ? (m[2] ?? '') : runIndent >= 0 ? line : '';
    if (UNSAFE.test(body)) bad.push(`${file}:${i + 1}`);
  }
  return bad;
}

test('the injection scan flags a ref in run and allows it in env', () => {
  assert.deepEqual(unsafeRunLines('x', '      - run: echo ${{ github.head_ref }}'), ['x:1']);
  assert.deepEqual(unsafeRunLines('x', '      - run: |\n          echo ${{ github.event.pull_request.title }}'), ['x:2']);
  assert.deepEqual(unsafeRunLines('x', '      - env:\n          H: ${{ github.head_ref }}\n        run: echo "$H"'), []);
});

test('no workflow run step interpolates a ref, head or event field', () => {
  const dir = '.github/workflows';
  const files = [...readdirSync(dir).map((f) => join(dir, f)), ...(existsSync('action.yml') ? ['action.yml'] : [])];
  const bad = files.flatMap((f) => unsafeRunLines(f, readFileSync(f, 'utf8')));
  assert.deepEqual(bad, [], 'pass these values through env and quote them');
});
