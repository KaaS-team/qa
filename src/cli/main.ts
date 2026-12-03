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
  // Help is answered here, before the command parses, so `<command> --help` never runs it or fails on an unknown option.
  const end = rest.indexOf('--');
  const options = end === -1 ? rest : rest.slice(0, end);
  if (options.includes('--help') || options.includes('-h')) {
    console.log(command.usage);
    return 0;
  }
  return command.run({
    argv: rest,
    cwd: process.cwd(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}

