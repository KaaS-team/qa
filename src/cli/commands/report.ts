/** kaas-qa report: export a run to Allure result files and one OpenTelemetry span per test. Owned by A22. */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadRun, sendOtel, writeAllure } from '../../report/index.ts';
import { defineCommand } from '../types.ts';

const USAGE = `usage: kaas-qa report [--run <id>] [--allure <dir>] [--otel <endpoint>]
Exports a run (the newest by default). --allure writes Allure result files with steps and attachments to <dir>.
--otel sends one span per test case to <endpoint>/v1/traces as OTLP over HTTP with JSON.`;

export default defineCommand({
  name: 'report',
  summary: 'Export a run to Allure result files and OpenTelemetry spans.',
  owner: 'A22',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE);
      return 0;
    }
    try {
      const { values } = parseArgs({ args: ctx.argv, options: { run: { type: 'string' }, allure: { type: 'string' }, otel: { type: 'string' } } });
      if (!values.allure && !values.otel) {
        ctx.err('Give --allure <dir>, --otel <endpoint>, or both.');
        return 1;
      }
      const run = loadRun(ctx.cwd, values.run);
      if (values.allure) {
        const files = writeAllure(ctx.cwd, run, resolve(ctx.cwd, values.allure));
        ctx.out(`Wrote ${files.length} Allure result file(s) to ${values.allure}.`);
      }
      if (values.otel) {
        const n = await sendOtel(ctx.cwd, run, values.otel);
        ctx.out(`Sent ${n} span(s) to ${values.otel}.`);
      }
      return 0;
    } catch (e) {
      ctx.err(`kaas-qa report: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  },
});
