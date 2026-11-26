/** MCP tool labels-add: put a label on a test case. Write scope. Labels are never removed here. */
import { defineTool, str } from '../types.ts';
import { readCollection, writeCollection } from '../workspace.ts';

interface Entry { id: string; test_id: string; labels: string[] }

export default defineTool({
  name: 'labels-add',
  description: 'Add a label to a test case.',
  scope: 'write',
  inputSchema: { type: 'object', properties: { test_id: { type: 'string' }, label: { type: 'string' } }, required: ['test_id', 'label'], additionalProperties: false },
  async handler(input) {
    const all = readCollection<Entry>('labels');
    const testId = str(input, 'test_id');
    let entry = all.find((e) => e.test_id === testId);
    if (!entry) all.push((entry = { id: testId, test_id: testId, labels: [] }));
    const label = str(input, 'label');
    if (!entry.labels.includes(label)) entry.labels.push(label);
    writeCollection('labels', all);
    return entry;
  },
});
