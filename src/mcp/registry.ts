/** Discovers MCP tools: every file in ./tools/ is one tool, so adding a tool is adding a file. */
import { readdirSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Tool } from './types.ts';

const ext = extname(fileURLToPath(import.meta.url));
const dir = new URL('./tools/', import.meta.url);

export async function loadTools(): Promise<Tool[]> {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(ext) && !f.endsWith(`.d${ext}`))
    .sort();
  const tools: Tool[] = [];
  for (const file of files) {
    const mod = (await import(new URL(file, dir).href)) as { default?: Tool };
    const tool = mod.default;
    if (!tool) throw new Error(`src/mcp/tools/${file}: no default export`);
    if (tool.name !== basename(file, ext)) {
      throw new Error(`src/mcp/tools/${file}: name "${tool.name}" must match the file name`);
    }
    tools.push(tool);
  }
  return tools;
}
