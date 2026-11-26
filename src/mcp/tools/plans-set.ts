/** MCP tool plans-set: create a plan or replace its test list. Write scope. Plans are never deleted here. */
import { defineTool, str } from '../types.ts';
import { nextId, readCollection, writeCollection } from '../workspace.ts';

interface Plan { id: string; name: string; tests: string[] }

export default defineTool({
  name: 'plans-set',
  description: 'Create a plan from a name and test ids, or replace the tests of an existing plan by id.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string' }, tests: { type: 'array', items: { type: 'string' } }, plan_id: { type: 'string' } },
    required: ['name', 'tests'],
    additionalProperties: false,
  },
  async handler(input) {
    const plans = readCollection<Plan>('plans');
    const tests = Array.isArray(input['tests']) ? input['tests'].map(String) : [];
    const existing = typeof input['plan_id'] === 'string' ? plans.find((p) => p.id === input['plan_id']) : undefined;
    const plan = existing ?? { id: nextId('plan', plans), name: str(input, 'name'), tests };
    if (existing) Object.assign(existing, { name: str(input, 'name'), tests });
    else plans.push(plan);
    writeCollection('plans', plans);
    return plan;
  },
});
