/** Shared by every testing mode: external tool lookup and the findings store. Owned by Ticket 0; lanes import it. */
export { TOOLS, ToolMissing, envName, resolveTool, runTool, type ToolName, type ToolResult } from './tool.ts';
export { readFindings, writeFindings } from './findings.ts';
