/** MCP tool compile: the agent-facing twin of `kaas-qa compile`. Owned by Q9 with Q1. */
import { compileTests } from '../../compile/index.ts';
import { DEFAULT_SPEC_DIR } from '../../runner/run.ts';
import { selectTests } from '../jobs.ts';
import { defineTool, ToolInputError } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'compile',
  description:
    'Compile markdown tests into plain Playwright specs under qa/specs/, from their last passing run. Test data and "open the latest email" steps compile to code that reads data.json values and the inbox.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      tests: { type: 'array', items: { type: 'string' }, description: 'Test ids. Absent means all tests under qa/.' },
      env: { type: 'string', description: 'Environment whose data.json overrides apply, for example staging.' },
    },
    additionalProperties: false,
  },
  async handler(input) {
    const ids = Array.isArray(input['tests']) ? input['tests'].map(String) : undefined;
    const env = typeof input['env'] === 'string' && input['env'] ? safeId(input['env'], 'env') : undefined;
    let tests;
    try {
      tests = selectTests(ids);
    } catch (e) {
      if (e instanceof ToolInputError) throw e;
      throw new ToolInputError('No tests found. Add *.qa.md files under qa/.');
    }
    try {
      return { specs: compileTests(tests, { cwd: workspace(), outDir: DEFAULT_SPEC_DIR, env }) };
    } catch (e) {
      throw new ToolInputError((e as Error).message);
    }
  },
});
