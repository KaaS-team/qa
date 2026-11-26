/** Discovers commands: every file in ./commands/ is one command, so adding a command is adding a file. */
import { readdirSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from './types.ts';

const ext = extname(fileURLToPath(import.meta.url));
const dir = new URL('./commands/', import.meta.url);

export async function loadCommands(): Promise<Command[]> {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(ext) && !f.endsWith(`.d${ext}`))
    .sort();
  const commands: Command[] = [];
  for (const file of files) {
    const mod = (await import(new URL(file, dir).href)) as { default?: Command };
    const command = mod.default;
    if (!command) throw new Error(`src/cli/commands/${file}: no default export`);
    if (command.name !== basename(file, ext)) {
      throw new Error(`src/cli/commands/${file}: name "${command.name}" must match the file name`);
    }
    commands.push(command);
  }
  return commands;
}
