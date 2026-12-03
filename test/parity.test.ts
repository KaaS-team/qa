// Structural: every CLI command has an MCP tool of the same name, or an exemption with a reason.
import assert from 'node:assert/strict';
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
