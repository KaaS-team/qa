/** kaas-qa llm-eval: run promptfoo against an AI endpoint and record failed assertions as findings. Owned by A11. */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLlmEval } from '../../llm-eval/index.ts';
import { STARTER_CONFIG } from '../../llm-eval/starter.ts';
import { defineCommand } from '../types.ts';

const USAGE = `usage: kaas-qa llm-eval --config <promptfooconfig.yaml> [--run <id>] [--json]
       kaas-qa llm-eval --init
Runs promptfoo (install: npm install -g promptfoo) and writes a finding for each failed assertion.
--init writes a starter promptfooconfig.yaml with hallucination, jailbreak and PII-leak checks.
Exit 0 when every assertion passed, 1 when any failed.`;

export default defineCommand({
  name: 'llm-eval',
  summary: 'Run promptfoo evals against an AI endpoint and record failures as findings.',
  owner: 'A11',
  usage: USAGE,
  async run(ctx) {
    if (ctx.argv.includes('--help') || ctx.argv.includes('-h')) {
      ctx.out(USAGE);
      return 0;
    }
    const flag = (n: string) => {
      const i = ctx.argv.indexOf(n);
      return i >= 0 ? ctx.argv[i + 1] : undefined;
    };
    if (ctx.argv.includes('--init')) {
      const p = join(ctx.cwd, 'promptfooconfig.yaml');
      if (existsSync(p)) {
        ctx.err('promptfooconfig.yaml already exists; not overwriting it.');
        return 1;
      }
      writeFileSync(p, STARTER_CONFIG);
      ctx.out('Wrote promptfooconfig.yaml. Set LLM_EVAL_URL, then run: kaas-qa llm-eval --config promptfooconfig.yaml');
      return 0;
    }
    const config = flag('--config');
    if (!config) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const r = await runLlmEval({ cwd: ctx.cwd, config, runId: flag('--run') });
      if (ctx.argv.includes('--json')) ctx.out(JSON.stringify({ run_id: r.runId, output: r.output, findings: r.findings }, null, 2));
      else {
        ctx.out(r.findings.length === 0 ? `All assertions passed (${r.runId}).` : `${r.findings.length} failed assertion(s) (${r.runId}):`);
        for (const f of r.findings) ctx.out(`${f.severity.padEnd(8)} ${f.title}`);
      }
      return r.findings.length === 0 ? 0 : 1;
    } catch (e) {
      ctx.err(`kaas-qa llm-eval: ${(e as Error).message}`);
      return 2;
    }
  },
});
