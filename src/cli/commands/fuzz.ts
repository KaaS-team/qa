/** kaas-qa fuzz: API fuzzing from an OpenAPI document with Schemathesis. Owned by A06 of Agentic QA. */
import { parseArgs } from 'node:util';
import { runFuzz } from '../../api/index.ts';
import { defineCommand } from '../types.ts';

const USAGE = `usage: kaas-qa fuzz --spec <openapi.json|url> --base-url <url> [--run <id>] [--max-examples <n>] [--json]
Runs Schemathesis (st) against the API and writes one finding per failed check to .kaas-qa/findings/.
Auth headers: set "fuzz": { "auth_headers_file": "<file>" } in kaas-qa.config.json. The file is a JSON object of header names and values.
Exit 0 when clean, 1 when findings were written, 2 on a usage or tool error.`;

export default defineCommand({
  name: 'fuzz',
  summary: 'Fuzz an API from its OpenAPI document with Schemathesis.',
  owner: 'A06',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE);
      return 0;
    }
    try {
      const { values } = parseArgs({
        args: ctx.argv,
        options: { spec: { type: 'string' }, 'base-url': { type: 'string' }, run: { type: 'string' }, 'max-examples': { type: 'string' }, json: { type: 'boolean' } },
        strict: true,
      });
      if (!values.spec || !values['base-url']) {
        ctx.err('kaas-qa fuzz: --spec and --base-url are required.');
        ctx.err(USAGE);
        return 2;
      }
      const max = values['max-examples'] ? Number(values['max-examples']) : undefined;
      if (max !== undefined && (!Number.isInteger(max) || max < 1)) throw new Error('--max-examples must be a positive whole number.');
      const r = await runFuzz(ctx.cwd, { spec: values.spec, baseUrl: values['base-url'], ...(values.run ? { runId: values.run } : {}), ...(max ? { maxExamples: max } : {}) });
      if (values.json) ctx.out(JSON.stringify(r.findings, null, 2));
      else if (r.findings.length === 0) ctx.out(`No failures found (run ${r.runId}).`);
      else for (const f of r.findings) ctx.out(`${f.severity.padEnd(8)} ${f.kind.padEnd(16)} ${f.title}  (${f.run_id}/${f.id})`);
      return r.findings.length ? 1 : 0;
    } catch (e) {
      ctx.err(`kaas-qa fuzz: ${e instanceof Error ? e.message : String(e)}`);
      return 2;
    }
  },
});
