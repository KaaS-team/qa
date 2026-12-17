/** MCP tool mobile: the agent-facing twin of `kaas-qa mobile`. Owned by A03. */
import { CACHE_MODES, isCacheMode } from '../../replay/index.ts';
import { runMobile } from '../../mobile/driver-run.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'mobile',
  description: 'Run tests on an Android or iOS device through mobile-mcp and wait for the result. Writes a run with mode mobile and a finding per failed test.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      device: { type: 'string', description: 'Device id from mobile-mcp.' },
      tests: { type: 'array', items: { type: 'string' }, description: 'Test files or folders. Absent means qa/.' },
      app: { type: 'string', description: 'Path of the .apk, .ipa or .app to install first.' },
      app_id: { type: 'string', description: 'Package name or bundle id to launch first.' },
      cache_mode: { type: 'string', enum: [...CACHE_MODES] },
    },
    required: ['device'],
    additionalProperties: false,
  },
  async handler(input) {
    const mode = input['cache_mode'];
    if (mode !== undefined && !isCacheMode(mode)) throw new ToolInputError(`cache_mode must be one of ${CACHE_MODES.join(', ')}.`);
    const paths = Array.isArray(input['tests']) && input['tests'].length ? input['tests'].map(String) : ['qa'];
    const r = await runMobile({
      cwd: workspace(),
      paths,
      device: str(input, 'device'),
      ...(str(input, 'app', false) ? { app: str(input, 'app', false) } : {}),
      ...(str(input, 'app_id', false) ? { appId: str(input, 'app_id', false) } : {}),
      ...(mode ? { cacheMode: mode } : {}),
    });
    return { run: r.run, findings: r.findings.length, messages: r.messages };
  },
});
