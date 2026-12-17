/** MCP tool load: k6 load test of an OpenAPI spec or flow. Write scope, since it sends traffic and stores findings. */
import { runLoad } from '../../load/index.ts';
import { defineTool, ToolInputError } from '../types.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'load',
  description: 'Run a k6 load test against the configured base URL (or an allowlisted host) from an OpenAPI spec or a flow, and return findings for broken p95 latency and error rate thresholds.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      spec: { type: 'string', description: 'Path to an OpenAPI 3 JSON file in the workspace.' },
      flow: { type: 'string', description: 'Path to a *.qa.md test in the workspace.' },
      base_url: { type: 'string' },
      duration_seconds: { type: 'number' },
      vus: { type: 'number' },
      p95_ms: { type: 'number' },
      error_rate: { type: 'number' },
    },
    additionalProperties: false,
  },
  async handler(input) {
    const spec = typeof input['spec'] === 'string' ? input['spec'] : '';
    const flow = typeof input['flow'] === 'string' ? input['flow'] : '';
    for (const p of [spec, flow]) if (p.startsWith('/') || p.split('/').includes('..')) throw new ToolInputError('Paths must stay inside the workspace.');
    const args: string[] = [];
    if (spec) args.push('--spec', spec);
    if (flow) args.push('--flow', flow);
    const map: Array<[string, string]> = [['base_url', '--base-url'], ['duration_seconds', '--duration'], ['vus', '--vus'], ['p95_ms', '--p95'], ['error_rate', '--error-rate']];
    for (const [k, flag] of map) if (input[k] !== undefined) args.push(flag, String(input[k]));
    const r = await runLoad(args, workspace());
    if (r.code > 1 || (r.code === 1 && !r.data)) throw new ToolInputError(r.lines.join('\n'));
    return { passed: r.code === 0, lines: r.lines, ...(r.data as object) };
  },
});
