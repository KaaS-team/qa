/** kaas-qa notify: post a digest or a finding alert to a Slack or Teams webhook. Owned by A15. */
import { sendDigest, sendFinding } from '../../integrations/notify.ts';
import { defineCommand } from '../types.ts';

const USAGE = `usage: kaas-qa notify --digest <run.json> | --finding <id>
Posts to the Slack or Teams incoming webhook named by notify.webhook_file in kaas-qa.config.json
(notify.kind is slack or teams). The digest has counts by severity, the top five open findings and a run link.`;

export default defineCommand({
  name: 'notify',
  summary: 'Post a findings digest or alert to Slack or Teams.',
  owner: 'A15',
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
    const digest = flag('--digest');
    const finding = flag('--finding');
    if (!digest === !finding) {
      ctx.err(USAGE);
      return 1;
    }
    try {
      const r = digest ? await sendDigest(ctx.cwd, digest) : await sendFinding(ctx.cwd, finding as string);
      ctx.out(`Posted ${r.sent} to ${r.kind}.`);
      return 0;
    } catch (e) {
      ctx.err(`kaas-qa notify: ${(e as Error).message}`);
      return 1;
    }
  },
});
