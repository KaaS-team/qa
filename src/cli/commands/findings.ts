/** kaas-qa findings: the problems every testing mode found, from one store. Owned by Ticket 0 of Agentic QA. */
import { readFindings } from '../../modes/index.ts';
import { defineCommand } from '../types.ts';

const USAGE = `usage: kaas-qa findings [--run <id>] [--mode <mode>] [--open] [--json]
Lists findings from .kaas-qa/findings/, worst first. --open hides resolved and ignored ones.`;
const RANK = { critical: 0, major: 1, minor: 2, info: 3 } as const;

export default defineCommand({
  name: 'findings',
  summary: 'List the problems every testing mode found, worst first.',
  owner: 'A0',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help')) {
      ctx.out(USAGE);
      return 0;
    }
    const flag = (n: string) => {
      const i = ctx.argv.indexOf(n);
      return i >= 0 ? ctx.argv[i + 1] : undefined;
    };
    let list = readFindings(ctx.cwd, flag('--run'));
    const mode = flag('--mode');
    if (mode) list = list.filter((f) => f.mode === mode);
    if (ctx.argv.includes('--open')) list = list.filter((f) => (f.status ?? 'open') === 'open');
    list.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.id.localeCompare(b.id));
    if (ctx.argv.includes('--json')) {
      ctx.out(JSON.stringify(list, null, 2));
      return 0;
    }
    if (list.length === 0) ctx.out('No findings.');
    for (const f of list) ctx.out(`${f.severity.padEnd(8)} ${f.mode.padEnd(9)} ${f.title}  (${f.run_id}/${f.id})`);
    return 0;
  },
});
