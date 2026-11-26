/** kaas-qa entry: dispatches argv[2] to the matching command from the registry. */
import { loadCommands } from './registry.ts';

export async function main(argv: string[]): Promise<number> {
  const commands = await loadCommands();
  const [name, ...rest] = argv;
  const command = commands.find((c) => c.name === name);
  if (!command) {
    const width = Math.max(...commands.map((c) => c.name.length));
    console.log('usage: kaas-qa <command> [options]\n');
    for (const c of commands) console.log(`  ${c.name.padEnd(width)}  ${c.summary}`);
    return name === undefined || name === '--help' || name === '-h' ? 0 : 1;
  }
  return command.run({
    argv: rest,
    cwd: process.cwd(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}

