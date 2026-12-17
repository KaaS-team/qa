// Structural: every CLI command has an MCP tool of the same name, or an exemption with a reason.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadCommands } from '../src/cli/registry.ts';
import { loadTools } from '../src/mcp/registry.ts';

test('every CLI command has an MCP tool or a stated exemption', async () => {
  const tools = new Set((await loadTools()).map((t) => t.name));
  const missing: string[] = [];
  for (const c of await loadCommands()) {
    const exempt = (c.mcpExempt ?? '').trim();
    if (exempt && tools.has(c.name)) missing.push(`${c.name}: exempt but also has a tool; drop one`);
    else if (!exempt && !tools.has(c.name)) missing.push(`${c.name}: add src/mcp/tools/${c.name}.ts or set mcpExempt`);
    else if (exempt && exempt.split(/\s+/).length < 4) missing.push(`${c.name}: mcpExempt needs a reason, not a word`);
  }
  assert.deepEqual(missing, []);
});

test('every command and tool names an owner or description', async () => {
  for (const c of await loadCommands()) assert.match(c.owner, /^[A-Z]{1,2}\d+$/, `${c.name}: owner must be a ticket id`);
  for (const t of await loadTools()) assert.ok(t.description.length > 0, `${t.name}: empty description`);
});

test('the README tables name exactly the commands and tools that exist, none as planned', async () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const rows = (heading: string) => {
    const section = readme.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
    return section.split('\n').filter((l) => l.startsWith('| ') && l.includes('`'));
  };
  const commands = rows('Commands').map((l) => /^\| `([^`]+)`/.exec(l)?.[1] as string);
  const tools = rows('MCP tools').flatMap((l) => [...(l.split('|')[2] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1] as string));
  const check = (listed: string[], real: string[]) => {
    assert.deepEqual(listed.filter((n) => !real.includes(n)), [], 'README names something that does not exist');
    assert.deepEqual(real.filter((n) => !listed.includes(n)).sort(), [], 'README misses these');
  };
  check(commands, (await loadCommands()).map((c) => c.name));
  check(tools, (await loadTools()).map((t) => t.name));
  assert.deepEqual([...rows('Commands'), ...rows('MCP tools')].filter((l) => /planned/i.test(l)), []);
});
