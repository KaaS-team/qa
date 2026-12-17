/**
 * The lane fence. Twenty cloud lanes build Agentic QA at once; each owns the paths in its ticket's front matter, so
 * no two lanes edit one file. On a branch `aq/<ticket>` this fails when the diff touches a path the ticket does not
 * own. Run: node scripts/check-lane.ts [--base origin/main] [--branch aq/A01]. Other branches pass untouched.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TICKETS = 'docs/agentic-qa/tickets';
export const ID = /^[A-Z]\d{2}$/;

export interface Ticket {
  id: string;
  title: string;
  wave: string;
  model: string;
  depends: string[];
  owns: string[];
}

/** Reads the small YAML subset the ticket front matter uses: scalars, inline lists and `- item` lists. */
export function parseTicket(text: string): Ticket {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error('no front matter');
  const out: Record<string, string | string[]> = {};
  let list: string[] | undefined;
  for (const line of m[1]!.split('\n')) {
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (item && list) {
      list.push(item[1]!.trim());
      continue;
    }
    const kv = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv as unknown as [string, string, string];
    if (value === '') out[key] = list = [];
    else if (value.startsWith('[')) out[key] = list = value.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
    else (out[key] = value.trim()), (list = undefined);
  }
  const str = (k: string) => (typeof out[k] === 'string' ? (out[k] as string) : '');
  const arr = (k: string) => (Array.isArray(out[k]) ? (out[k] as string[]) : []);
  return { id: str('id'), title: str('title'), wave: str('wave'), model: str('model'), depends: arr('depends'), owns: arr('owns') };
}

export function loadTickets(root = '.'): Ticket[] {
  const dir = join(root, TICKETS);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => parseTicket(readFileSync(join(dir, f), 'utf8')));
}

/** `**` crosses folders, `*` stays inside one, `{a,b}` picks one. */
export function globToRegex(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      re += '(?:' + glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+?^$()|[\]\\]/g, '\\$&')).join('|') + ')';
      i = end;
    } else re += c.replace(/[.+?^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** The fixed text before a glob's first wildcard. Two globs can share a path only if one prefix starts the other. */
export function literalPrefix(glob: string): string {
  const i = glob.search(/[*{]/);
  return i < 0 ? glob : glob.slice(0, i);
}

export function mayOverlap(a: string, b: string): boolean {
  const [pa, pb] = [literalPrefix(a), literalPrefix(b)];
  if (!/[*{]/.test(a) && !/[*{]/.test(b)) return a === b;
  if (!/[*{]/.test(a)) return globToRegex(b).test(a);
  if (!/[*{]/.test(b)) return globToRegex(a).test(b);
  return pa.startsWith(pb) || pb.startsWith(pa);
}

/** Every ticket `id` depends on, directly or through others. */
export function ancestors(id: string, byId: Map<string, Ticket>, seen = new Set<string>()): Set<string> {
  for (const d of byId.get(id)?.depends ?? []) {
    if (seen.has(d)) continue;
    seen.add(d);
    ancestors(d, byId, seen);
  }
  return seen;
}

/**
 * Cloud lanes cannot push `.github/workflows/` (their token has no workflow scope), so a lane stages its workflow at
 * `ci/workflows/<file>` and the orchestrator moves it into place before merge. A staged file counts as its real path.
 */
export const STAGED_WORKFLOWS = 'ci/workflows/';
export function realPath(p: string): string {
  return p.startsWith(STAGED_WORKFLOWS) ? `.github/workflows/${p.slice(STAGED_WORKFLOWS.length)}` : p;
}

/** Paths in `changed` that the ticket does not own. */
export function outside(ticket: Ticket, changed: string[]): string[] {
  const res = ticket.owns.map(globToRegex);
  return changed.filter((p) => !res.some((r) => r.test(realPath(p))));
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const branch =
    arg('--branch') ?? process.env.GITHUB_HEAD_REF ?? execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim();
  const id = /^aq\/([A-Z]\d{2})$/.exec(branch)?.[1];
  if (!id) {
    console.log(`check-lane  ok  ${branch || 'detached'} is not a lane branch`);
    return 0;
  }
  const ticket = loadTickets().find((t) => t.id === id);
  if (!ticket) {
    console.log(`check-lane  FAIL  no ticket ${id} in ${TICKETS}`);
    return 1;
  }
  const base = arg('--base') ?? 'origin/main';
  const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const bad = outside(ticket, changed);
  if (bad.length) {
    console.log(`check-lane  FAIL  ${id} owns ${ticket.owns.join(', ')}; it may not change:\n  ${bad.join('\n  ')}`);
    return 1;
  }
  console.log(`check-lane  ok  ${id}: ${changed.length} changed file(s), all owned`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main());
