/** MCP tool mobile-compile: the agent-facing twin of `kaas-qa mobile-compile`. Owned by A04. */
import { resolve, relative, isAbsolute } from 'node:path';
import { compileMobileRecording } from '../../mobile/compile.ts';
import { defineTool, str, ToolInputError } from '../types.ts';
import { workspace } from '../workspace.ts';

export default defineTool({
  name: 'mobile-compile',
  description: 'Compile a recorded mobile run (a JSON file in the workspace) to a Maestro flow at .maestro/<test>.yaml, so CI replays it with maestro test and no model.',
  scope: 'write',
  inputSchema: {
    type: 'object',
    properties: { recording: { type: 'string', description: 'Workspace-relative path of the recording JSON.' } },
    required: ['recording'],
    additionalProperties: false,
  },
  async handler(input) {
    const file = resolve(workspace(), str(input, 'recording'));
    const rel = relative(workspace(), file);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new ToolInputError('recording must be inside the workspace.');
    try {
      return { flow: compileMobileRecording(file, { cwd: workspace() }) };
    } catch (e) {
      throw new ToolInputError((e as Error).message);
    }
  },
});
