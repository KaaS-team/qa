/** MCP tool nightly: the agent-facing twin of `kaas-qa nightly`. Owned by A14. */
import { defaultSteps, loadNightlyConfig, runNightly } from '../../nightly/index.ts';
import { defineTool } from '../types.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'nightly',
  description: 'Run the nightly plan (regression, re-crawl, configured modes) and return the digest of findings new since last night.',
  inputSchema: {
    type: 'object',
    properties: {
      skip: { type: 'array', items: { type: 'string' }, description: 'Step names to skip.' },
      only: { type: 'array', items: { type: 'string' }, description: 'Run only these steps.' },
    },
    additionalProperties: false,
  },
  async handler(input) {
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
    const cwd = workspace();
    const steps = defaultSteps(cwd, loadNightlyConfig(cwd), list(input['skip']), list(input['only']));
    return (await runNightly({ cwd, steps })).digest;
  },
});
