/** MCP tool cases-list: the plain-English test cases in the workspace. Read scope. */
import type { TestV1 } from '../../contracts/index.ts';
import { defineTool } from '../types.ts';
import { selectTests } from '../jobs.ts';
import { readCollection } from '../workspace.ts';

export default defineTool({
  name: 'cases-list',
  description: 'List the test cases under qa/ with their flow, tags and labels.',
  scope: 'read',
  inputSchema: { type: 'object', properties: { label: { type: 'string' } }, additionalProperties: false },
  async handler(input) {
    const labels = readCollection<{ test_id: string; labels: string[] }>('labels');
    const lab = (id: string) => labels.find((l) => l.test_id === id)?.labels ?? [];
    let tests: TestV1[];
    try {
      tests = selectTests(undefined);
    } catch {
      tests = [];
    }
    const cases = tests.map((t) => ({ id: t.id, title: t.title, flow: t.flow, tags: t.tags ?? [], labels: lab(t.id) }));
    return { cases: typeof input['label'] === 'string' ? cases.filter((c) => c.labels.includes(input['label'] as string)) : cases };
  },
});
