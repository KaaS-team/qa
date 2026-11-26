/** MCP tool rules-set: add a rule or change the text of one. Write scope. Rules are never deleted here. */
import { defineTool, str } from '../types.ts';
import { nextId, readCollection, writeCollection } from '../workspace.ts';

interface Rule { id: string; text: string }

export default defineTool({
  name: 'rules-set',
  description: 'Add a rule, or change the text of an existing rule by id.',
  scope: 'write',
  inputSchema: { type: 'object', properties: { text: { type: 'string' }, rule_id: { type: 'string' } }, required: ['text'], additionalProperties: false },
  async handler(input) {
    const rules = readCollection<Rule>('rules');
    const existing = typeof input['rule_id'] === 'string' ? rules.find((r) => r.id === input['rule_id']) : undefined;
    if (existing) existing.text = str(input, 'text');
    else rules.push({ id: nextId('rule', rules), text: str(input, 'text') });
    writeCollection('rules', rules);
    return { rules };
  },
});
