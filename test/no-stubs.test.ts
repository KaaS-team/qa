// Structural: no CLI command and no MCP tool ships the notImplemented placeholder.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadCommands } from '../src/cli/registry.ts';
import { loadTools } from '../src/mcp/registry.ts';

const root = new URL('..', import.meta.url).pathname;
const STUB = /\bnotImplemented(Tool)?\b/;

test('no CLI command or MCP tool calls notImplemented', async () => {
  const dirs = { 'src/cli/commands': (await loadCommands()).map((c) => c.name), 'src/mcp/tools': (await loadTools()).map((t) => t.name) };
  const stubs: string[] = [];
  for (const [dir, names] of Object.entries(dirs)) {
    const files = readdirSync(join(root, dir)).filter((f) => f.endsWith('.ts'));
    assert.equal(files.length, names.length, `${dir}: every file is a registered command or tool`);
    for (const f of files) if (STUB.test(readFileSync(join(root, dir, f), 'utf8'))) stubs.push(`${dir}/${f}`);
  }
  assert.deepEqual(stubs, [], 'implement these or remove them');
});
