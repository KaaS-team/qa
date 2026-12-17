/** kaas-qa hurl: compile plain-English API flows to Hurl, run them, write findings, export masked cURL. Owned by A07. */
import { parseArgs } from 'node:util';
import { defineCommand } from '../types.ts';

// Top level on purpose, as in run.ts: the built bin must find these modules.
const api = () => import('../../api/hurl.ts');
const runner = () => import('../../runner/run.ts');

const USAGE = `usage: kaas-qa hurl <file|dir>... --url <base> [--compile-only] [--run-id <id>]
Compiles each *.api.md flow to a .hurl file, runs it with hurl --test --report-json, writes findings and a
cURL export per flow (secrets masked) under .kaas-qa/api/<run>/. A case that expects 401 passes when the API says 401.`;

export default defineCommand({
  name: 'hurl',
  summary: 'Compile plain-English API flows to Hurl, run them and write findings.',
  owner: 'A07',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE);
      return 0;
    }
    let args;
    try {
      args = parseArgs({
        args: ctx.argv,
        allowPositionals: true,
        options: { url: { type: 'string' }, 'compile-only': { type: 'boolean' }, 'run-id': { type: 'string' } },
      });
    } catch (e) {
      ctx.err(`${(e as Error).message}\n${USAGE}`);
      return 2;
    }
    const url = args.values.url;
    if (!url || !/^https?:\/\//.test(url) || args.positionals.length === 0) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const { findFlows, runFlows } = await api();
      const { modelFromConfig } = await runner();
      const results = await runFlows(findFlows(args.positionals, ctx.cwd), {
        cwd: ctx.cwd,
        baseUrl: url,
        model: modelFromConfig(ctx.cwd),
        runId: args.values['run-id'] ?? `hurl-${Date.now()}`,
        compileOnly: args.values['compile-only'] === true,
      });
      for (const r of results) ctx.out(`${r.passed ? 'pass' : 'FAIL'}  ${r.flow}  (${r.findings.length} findings)`);
      return results.every((r) => r.passed) ? 0 : 1;
    } catch (e) {
      ctx.err(`kaas-qa hurl: ${(e as Error).message}`);
      return 2;
    }
  },
});
