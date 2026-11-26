/** Parses an `@kaas-qa` mention in a PR comment into a command, and words the reply. */
export type MentionCommand =
  | { kind: 'deep-run'; flows: string[] }
  | { kind: 'rerun' }
  | { kind: 'help' }
  | { kind: 'unknown'; text: string };

const MENTION = /(^|[\s(])@kaas-qa\b[:,]?\s*([^\n]*)/i;

/** Returns undefined when the comment does not mention the bot. Bot authors are ignored so replies never loop. */
export function parseMention(body: string, author = ''): MentionCommand | undefined {
  if (/\[bot\]$|^kaas-qa$/i.test(author)) return undefined;
  const m = body.match(MENTION);
  if (!m) return undefined;
  const rest = (m[2] ?? '').trim();
  const [verb = '', ...args] = rest.split(/\s+/).filter(Boolean);
  switch (verb.toLowerCase()) {
    case 'deep':
    case 'deeper':
    case 'review':
    case 'run': {
      const flows = args.filter((a) => a !== 'on' && a !== 'flow' && a !== 'flows').map((a) => a.replace(/,$/, ''));
      return { kind: 'deep-run', flows };
    }
    case 'rerun':
    case 'retry':
      return { kind: 'rerun' };
    case '':
    case 'help':
      return { kind: 'help' };
    default:
      return { kind: 'unknown', text: rest };
  }
}

export function replyFor(cmd: MentionCommand): string {
  switch (cmd.kind) {
    case 'deep-run':
      return cmd.flows.length > 0
        ? `Starting a deeper run on: ${cmd.flows.join(', ')}. I will post the verdict here.`
        : 'Starting a deeper run on every flow this diff reaches. I will post the verdict here.';
    case 'rerun':
      return 'Rerunning the checks for this PR. I will post the verdict here.';
    case 'help':
      return 'Commands: `@kaas-qa deep [flow ...]` for a deeper run, `@kaas-qa rerun` to repeat the last run.';
    case 'unknown':
      return 'I did not understand that. Try `@kaas-qa help`.';
  }
}
