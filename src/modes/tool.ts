/**
 * External test tools (k6, hurl, schemathesis, zap, promptfoo, maestro, odiff, mobile-mcp) run as unmodified
 * binaries, never as libraries, so their licences stay outside this package. Each mode finds its tool here.
 * Override a path with KAAS_QA_<NAME>_BIN, for example KAAS_QA_K6_BIN=/opt/k6/k6.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export const TOOLS = {
  k6: { bin: 'k6', install: 'https://grafana.com/docs/k6/latest/set-up/install-k6/' },
  hurl: { bin: 'hurl', install: 'https://hurl.dev/docs/installation.html' },
  schemathesis: { bin: 'st', install: 'pipx install schemathesis' },
  zap: { bin: 'zap-baseline.py', install: 'docker image ghcr.io/zaproxy/zaproxy:stable' },
  promptfoo: { bin: 'promptfoo', install: 'npm install -g promptfoo' },
  maestro: { bin: 'maestro', install: 'https://docs.maestro.dev/getting-started/installing-maestro' },
  odiff: { bin: 'odiff', install: 'npm install -g odiff-bin' },
  'mobile-mcp': { bin: 'mobile-mcp', install: 'npm install -g @mobilenext/mobile-mcp' },
} as const;
export type ToolName = keyof typeof TOOLS;

export class ToolMissing extends Error {
  readonly tool: ToolName;
  constructor(tool: ToolName) {
    super(`${tool} is not installed. Install it (${TOOLS[tool].install}) or set ${envName(tool)} to its path.`);
    this.tool = tool;
  }
}

export function envName(tool: ToolName): string {
  return `KAAS_QA_${tool.toUpperCase().replace(/-/g, '_')}_BIN`;
}

/** The binary's path, from its env override or PATH. Throws ToolMissing when neither has it. */
export function resolveTool(tool: ToolName, env: NodeJS.ProcessEnv = process.env): string {
  const set = env[envName(tool)];
  if (set) {
    if (!existsSync(set)) throw new ToolMissing(tool);
    return set;
  }
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, TOOLS[tool].bin);
    if (existsSync(p)) return p;
  }
  throw new ToolMissing(tool);
}

export interface ToolResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a tool to completion with a hard timeout. Never uses a shell, so arguments are never interpreted. */
export function runTool(
  path: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; input?: string } = {},
): Promise<ToolResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(path, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs ?? 10 * 60_000);
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveResult({ code: code ?? -1, stdout, stderr, timedOut });
    });
    // A tool that exits without reading its input closes the pipe; that is its answer, not our error.
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}
