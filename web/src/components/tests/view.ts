/**
 * Pure helpers for the Tests page chat (ticket B03), kept apart from the DOM so node:test can run them. The shapes
 * mirror src/dashboard/api/routes/tests*.ts; the page never holds a secret value, only the ref names the API sends.
 */
export interface Suggestion {
  id: string;
  title: string;
  feature: string;
  flow: string;
  why: string;
  steps: string[];
  expectations: string[];
  persona?: string;
  secret_ref?: string;
}

export interface DiffLine {
  op: ' ' | '+' | '-';
  text: string;
}

export interface Draft {
  reply: string[];
  id: string;
  path: string;
  title: string;
  markdown: string;
  exists: boolean;
  diff: DiffLine[];
  secrets: string[];
  withheld: number[];
  errors: string[];
}

export interface Chat {
  from: string;
  id: string;
  messages: string[];
}

export const WITHHELD = 'Secret value withheld. Name the login instead.';

/** The draft route path for a chat, with every message as one `say`. */
export function draftPath(chat: Chat): string {
  const q = new URLSearchParams();
  if (chat.from) q.set('from', chat.from);
  if (chat.id.trim()) q.set('id', chat.id.trim());
  for (const m of chat.messages) q.append('say', m);
  const s = q.toString();
  return `tests/draft${s ? `?${s}` : ''}`;
}

/**
 * What the chat log shows: each message the person sent, except one the API flagged as a secret, which shows as a
 * placeholder. The message is also dropped from the chat, so it is never sent again.
 */
export function forget(chat: Chat, withheld: number[]): { chat: Chat; dropped: number } {
  const drop = new Set(withheld);
  return { chat: { ...chat, messages: chat.messages.filter((_, i) => !drop.has(i)) }, dropped: drop.size };
}

export function diffStats(diff: DiffLine[]): { added: number; removed: number } {
  return { added: diff.filter((d) => d.op === '+').length, removed: diff.filter((d) => d.op === '-').length };
}

/** The one line under the diff: what approving does. */
export function approveLabel(d: Draft): string {
  const { added, removed } = diffStats(d.diff);
  if (d.errors.length) return d.errors[0] as string;
  if (d.exists && added === 0 && removed === 0) return `${d.path} already says this.`;
  return `${d.exists ? 'Edits' : 'Creates'} ${d.path}: ${added} added, ${removed} removed.`;
}

export const canApprove = (d: Draft): boolean => d.errors.length === 0 && d.diff.some((l) => l.op !== ' ');

/** The shell command that turns the approved file into a Playwright spec. */
export const compileCommand = (d: Draft): string => `kaas-qa compile ${d.path}`;
