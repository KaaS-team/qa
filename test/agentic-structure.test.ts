// Structural: every testing mode has a command, an MCP tool, a web page, docs and a demo case.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadCommands } from '../src/cli/registry.ts';
import { loadTools } from '../src/mcp/registry.ts';

const root = new URL('..', import.meta.url).pathname;
const schema = JSON.parse(readFileSync(join(root, 'schemas', 'finding.v1.json'), 'utf8')) as { $defs: { FindingMode: { enum: string[] } } };
const MODES = schema.$defs.FindingMode.enum;

type Surface = { command: string; tool: string; page: string; doc: string; docCommand?: string };

/** Where each finding mode lives. The mode list comes from finding.v1, so a new mode fails here until it is placed. */
const SURFACES: Record<string, Surface> = {
  web: { command: 'run', tool: 'run', page: 'runs', doc: 'ci', docCommand: 'ci' },
  mobile: { command: 'mobile', tool: 'mobile', page: 'mobile', doc: 'mobile' },
  api: { command: 'fuzz', tool: 'fuzz', page: 'security', doc: 'fuzz' },
  load: { command: 'load', tool: 'load', page: 'load', doc: 'load' },
  visual: { command: 'coverage', tool: 'coverage', page: 'visual', doc: 'visual' },
  a11y: { command: 'security', tool: 'security', page: 'security', doc: 'security' },
  security: { command: 'security', tool: 'security', page: 'security', doc: 'security' },
  'llm-eval': { command: 'llm-eval', tool: 'llm-eval', page: 'insights', doc: 'llm-eval' },
  voice: { command: 'voice', tool: 'voice', page: 'insights', doc: 'voice' },
};

/** Modes with no demo case yet, each with the reason. Starts as the modes B15 has not added; remove an entry when its case lands. */
const DEMO_PENDING: Record<string, string> = {
  mobile: 'needs an emulator, which the live demo does not run yet',
  api: 'no demo API under docs/demo yet',
  load: 'no demo load script under docs/demo yet',
  visual: 'no demo baseline under docs/demo yet',
  a11y: 'no demo a11y case under docs/demo yet',
  security: 'no demo security case under docs/demo yet',
  'llm-eval': 'no demo eval set under docs/demo yet',
  voice: 'no demo voice case under docs/demo yet',
};

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

/** A demo case is a file under docs/demo/ whose name starts with the mode, or a .qa.md case for the web mode. */
function hasDemoCase(mode: string): boolean {
  const files = walk(join(root, 'docs', 'demo')).map((f) => f.slice(join(root, 'docs', 'demo').length + 1));
  if (mode === 'web') return files.some((f) => f.endsWith('.qa.md'));
  return files.some((f) => f.split('/').some((p) => p === mode || p.startsWith(`${mode}.`) || p.startsWith(`${mode}-`)));
}

test('every finding mode is placed in the table, and the table has no stranger', () => {
  assert.deepEqual(Object.keys(SURFACES).sort(), [...MODES].sort());
});

test('every mode has a CLI command and an MCP tool', async () => {
  const commands = new Set((await loadCommands()).map((c) => c.name));
  const tools = new Set((await loadTools()).map((t) => t.name));
  const missing: string[] = [];
  for (const [mode, s] of Object.entries(SURFACES)) {
    if (!commands.has(s.command)) missing.push(`${mode}: no command ${s.command}`);
    if (!tools.has(s.tool)) missing.push(`${mode}: no MCP tool ${s.tool}`);
  }
  assert.deepEqual(missing, []);
});

test('every mode has a web page with content', () => {
  const missing: string[] = [];
  for (const [mode, s] of Object.entries(SURFACES)) {
    const page = join(root, 'web', 'src', 'pages', s.page, 'index.astro');
    if (!existsSync(page)) missing.push(`${mode}: no web/src/pages/${s.page}/index.astro`);
    else if (readFileSync(page, 'utf8').trim().length === 0) missing.push(`${mode}: web/src/pages/${s.page}/index.astro is empty`);
  }
  assert.deepEqual(missing, []);
});

test('every mode has a doc that shows its command', () => {
  const missing: string[] = [];
  for (const [mode, s] of Object.entries(SURFACES)) {
    const doc = join(root, 'docs', 'modes', `${s.doc}.md`);
    if (!existsSync(doc)) missing.push(`${mode}: no docs/modes/${s.doc}.md`);
    else if (!readFileSync(doc, 'utf8').includes(`kaas-qa ${s.docCommand ?? s.command}`)) missing.push(`${mode}: docs/modes/${s.doc}.md never shows "kaas-qa ${s.docCommand ?? s.command}"`);
  }
  assert.deepEqual(missing, []);
});

test('every mode has a demo case, or a stated reason it does not yet', () => {
  const missing = MODES.filter((m) => !hasDemoCase(m) && !(m in DEMO_PENDING));
  assert.deepEqual(missing, [], `Add a demo case under docs/demo/ for ${missing.join(', ')}, or list it in DEMO_PENDING with a reason.`);
});

test('the demo allowlist names only real modes that still lack a case', () => {
  for (const [mode, why] of Object.entries(DEMO_PENDING)) {
    assert.ok(MODES.includes(mode), `${mode} is not a finding mode`);
    assert.ok(why.trim().split(/\s+/).length >= 4, `${mode} needs a reason`);
    assert.ok(!hasDemoCase(mode), `${mode} has a demo case now; remove it from DEMO_PENDING`);
  }
});
