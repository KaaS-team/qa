/** MCP tool report: write Allure result files for a run inside the workspace. OTLP export stays CLI-only. */
import { join } from 'node:path';
import { loadRun, writeAllure } from '../../report/index.ts';
import { defineTool } from '../types.ts';
import { safeId, workspace } from '../workspace.ts';

export default defineTool({
  name: 'report',
  description: 'Write Allure result files for a run (the newest by default) to .kaas-qa/report/<run>/allure and return the file count.',
  scope: 'write',
  inputSchema: { type: 'object', properties: { run_id: { type: 'string' } }, additionalProperties: false },
  async handler(input) {
    const cwd = workspace();
    const run = loadRun(cwd, typeof input['run_id'] === 'string' ? safeId(input['run_id'], 'run_id') : undefined);
    const dir = join('.kaas-qa', 'report', run.id, 'allure');
    const files = writeAllure(cwd, run, join(cwd, dir));
    return { run_id: run.id, dir, results: files.length };
  },
});
