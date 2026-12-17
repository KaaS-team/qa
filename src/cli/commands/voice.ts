/** kaas-qa voice (experimental): drive a scripted caller against a voice agent and judge each goal. Owned by A23. */
import { runVoice } from '../../voice/index.ts';
import { defineCommand } from '../types.ts';

const runner = () => import('../../runner/run.ts');

const USAGE = `usage: kaas-qa voice --scenario <file.json> [--run <id>] [--json]
EXPERIMENTAL. Connects to the scenario's Pipecat-compatible WebSocket, plays the caller's lines, records the
transcript, and has the judge model score each goal. A failed goal is written as a finding (mode voice).
Exit 0 when every goal was met, 1 when any failed, 2 on a bad scenario or connection.`;

export default defineCommand({
  name: 'voice',
  summary: 'Experimental: test a voice agent with a scripted caller and a judge model.',
  owner: 'A23',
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
    const scenarioPath = flag('--scenario');
    if (!scenarioPath) {
      ctx.err(USAGE);
      return 2;
    }
    try {
      const model = async () => (await runner()).modelFromConfig(ctx.cwd);
      const r = await runVoice({ cwd: ctx.cwd, scenarioPath, model, runId: flag('--run') });
      if (ctx.argv.includes('--json')) ctx.out(JSON.stringify({ run_id: r.runId, verdicts: r.verdicts, findings: r.findings }, null, 2));
      else {
        ctx.out(r.findings.length === 0 ? `All goals met (${r.runId}).` : `${r.findings.length} goal(s) not met (${r.runId}):`);
        for (const f of r.findings) ctx.out(`${f.severity.padEnd(8)} ${f.title}`);
      }
      return r.findings.length === 0 ? 0 : 1;
    } catch (e) {
      ctx.err(`kaas-qa voice: ${(e as Error).message}`);
      return 2;
    }
  },
});
