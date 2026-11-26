/** Writes the MCP client config for Claude Code, Codex or Cursor. Merges, never replaces other servers. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const CLIENTS = ['claude-code', 'codex', 'cursor'] as const;
export type Client = (typeof CLIENTS)[number];
export const SERVER_NAME = 'kaas-qa';

export interface ConfigureOptions {
  client: Client;
  /** Project folder for Claude Code and Cursor. */
  cwd: string;
  /** Home folder for Codex. Defaults to the user's home. */
  home?: string;
  scope?: 'read' | 'write';
  /** Remote server URL. Absent means run locally over stdio. */
  http?: string;
}

export function configPath(o: ConfigureOptions): string {
  if (o.client === 'claude-code') return join(o.cwd, '.mcp.json');
  if (o.client === 'cursor') return join(o.cwd, '.cursor', 'mcp.json');
  return join(o.home ?? homedir(), '.codex', 'config.toml');
}

function entry(o: ConfigureOptions): Record<string, unknown> {
  if (o.http) return o.client === 'claude-code' ? { type: 'http', url: o.http } : { url: o.http };
  const args = ['kaas-qa', 'mcp', ...(o.scope === 'read' ? ['--scope', 'read'] : [])];
  return { command: 'npx', args };
}

export function configure(o: ConfigureOptions): string {
  if (o.http && !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)/.test(o.http)) throw new Error('--http must be an https URL.');
  const path = configPath(o);
  mkdirSync(dirname(path), { recursive: true });
  if (o.client === 'codex') {
    const old = existsSync(path) ? readFileSync(path, 'utf8') : '';
    writeFileSync(path, replaceTomlTable(old, `mcp_servers.${SERVER_NAME}`, tomlEntry(entry(o))));
  } else {
    let json: { mcpServers?: Record<string, unknown> } = {};
    if (existsSync(path)) {
      try {
        json = JSON.parse(readFileSync(path, 'utf8')) as typeof json;
      } catch {
        throw new Error(`${path} is not valid JSON. Fix it or move it, then run this again.`);
      }
    }
    json.mcpServers = { ...json.mcpServers, [SERVER_NAME]: entry(o) };
    writeFileSync(path, JSON.stringify(json, null, 2) + '\n');
  }
  return path;
}

function tomlEntry(e: Record<string, unknown>): string {
  const v = (x: unknown): string => (Array.isArray(x) ? `[${x.map(v).join(', ')}]` : JSON.stringify(x));
  return Object.entries(e).filter(([k]) => k !== 'type').map(([k, x]) => `${k} = ${v(x)}`).join('\n');
}

/** Replaces the `[name]` table, or appends it. Other tables are untouched. */
function replaceTomlTable(text: string, name: string, body: string): string {
  const lines = text.split('\n');
  const head = `[${name}]`;
  const start = lines.findIndex((l) => l.trim() === head);
  const block = [head, ...body.split('\n'), ''];
  if (start === -1) return (text && !text.endsWith('\n') ? text + '\n' : text) + (text ? '\n' : '') + block.join('\n');
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end++;
  return [...lines.slice(0, start), ...block, ...lines.slice(end)].join('\n');
}
