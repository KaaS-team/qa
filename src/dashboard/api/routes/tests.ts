/**
 * Chat authoring for the web app's Tests page (ticket B03). The route lists the `*.qa.md` tests in qa/; the named
 * exports are the pure pieces the two sibling routes share: suggested-test cards from the knowledge graph, a draft
 * built from the chat messages, and the line diff a person approves.
 *
 * The API is read only and its handlers are synchronous, so drafting is rule based and never calls a model. A message
 * that holds a secret value is dropped and flagged: the draft names secrets only by their ref from knowledge.v1.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KnowledgeV1, TestV1 } from '../../../contracts/index.ts';
import { readKnowledge, setWorkspace } from '../../../mcp/workspace.ts';
import { defaultRules, redactText } from '../../../redact/index.ts';
import { parseQaMarkdown } from '../../../runner/markdown.ts';
import type { Store } from '../../data.ts';
import { ID_PATTERN, slug, TEST_DIR } from '../../pages/case-data.ts';
import type { ApiRoute } from '../types.ts';

/** One suggested-test card. `persona` and `secret_ref` come from a knowledge.v1 login, never a credential. */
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

export interface DraftReply {
  /** What the assistant says back, one line per message it read. */
  reply: string[];
  id: string;
  path: string;
  title: string;
  markdown: string;
  /** True when qa/<id>.qa.md already exists, so approving edits it. */
  exists: boolean;
  diff: DiffLine[];
  /** Secret refs the draft names. Never values. */
  secrets: string[];
  /** Indexes of messages that held a secret value; the page hides them. */
  withheld: number[];
  /** Empty when the compiler can read the draft. */
  errors: string[];
}

export const MAX_MESSAGES = 40;
export const MAX_MESSAGE = 500;

export function knowledgeOf(store: Store): KnowledgeV1 | undefined {
  setWorkspace(store.root);
  try {
    return readKnowledge() ?? undefined;
  } catch {
    return undefined;
  }
}

export function testsOf(store: Store): TestV1[] {
  try {
    return store.tests();
  } catch {
    return [];
  }
}

/** Features in the knowledge graph that no test covers yet, best first: a covered flow drops out. */
export function suggest(knowledge: KnowledgeV1 | undefined, tests: TestV1[]): Suggestion[] {
  if (!knowledge) return [];
  const covered = new Set(tests.map((t) => t.flow));
  const route = new Map(knowledge.routes.map((r) => [r.id, r]));
  const out: Suggestion[] = [];
  for (const f of knowledge.features) {
    if (covered.has(f.id)) continue;
    const routes = f.routes.map((id) => route.get(id)).filter((r) => r !== undefined);
    const first = routes[0];
    const needsLogin = routes.some((r) => r.requires_login);
    const login = needsLogin ? knowledge.logins[0] : undefined;
    const into = knowledge.edges.find((e) => first && e.to === first.id);
    const name = first?.title ?? f.name;
    const steps = [
      ...(into ? [`Open the ${route.get(into.from)?.title ?? into.from} page`, into.action] : [`Open the ${name} page${first ? ` at ${first.path}` : ''}`]),
    ];
    out.push({
      id: f.id,
      title: `${login ? `A ${login.persona}` : 'A visitor'} uses ${f.name}`,
      feature: f.name,
      flow: f.id,
      why: needsLogin ? `No test covers ${f.name}, and it needs a signed in user.` : `No test covers ${f.name} yet.`,
      steps,
      expectations: [`The ${name} page loads without an error`],
      ...(login ? { persona: login.persona, secret_ref: login.secret_ref } : {}),
    });
  }
  return out;
}

const SECRET_KEYS = [...new Set([...defaultRules.keys, 'passcode', 'pin', 'api key', 'otp'])].map((k) => k.replace(/[-_ ]/g, '[-_ ]?'));
const KEY_VALUE = new RegExp(`\\b(?:${SECRET_KEYS.join('|')})\\b\\s*(?:is|=|:|of)\\s*["']?[^\\s"']{3,}`, 'i');
const TOKEN = /\b(?:sk|pk|ghp|gho|xox[bp]|AKIA)[-_A-Za-z0-9]{12,}\b/;

/** True when a message carries a secret value: a key-value like "password is x", a token, a card or an SSN. */
export function holdsSecret(text: string): boolean {
  if (KEY_VALUE.test(text) || TOKEN.test(text)) return true;
  return redactText(text, { ...defaultRules, email: false }) !== text;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/[.]+$/, '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Builds the draft from a card and the chat, one message at a time. Pure: the caller reads the repo. */
export function draftFromChat(input: {
  messages: string[];
  suggestion?: Suggestion;
  knowledge?: KnowledgeV1;
  id?: string;
  existing?: (id: string) => string | undefined;
}): DraftReply {
  const s = input.suggestion;
  const logins = input.knowledge?.logins ?? [];
  let title = s?.title ?? '';
  let persona = s?.persona;
  let secretRef = s?.secret_ref;
  const steps = [...(s?.steps ?? [])];
  const expectations = [...(s?.expectations ?? [])];
  const reply: string[] = [];
  const withheld: number[] = [];
  if (s) reply.push(`Started from the ${s.feature} card: ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}, ${expectations.length} ${expectations.length === 1 ? 'check' : 'checks'}.`);

  input.messages.slice(0, MAX_MESSAGES).forEach((raw, i) => {
    const text = clean(raw.slice(0, MAX_MESSAGE));
    if (!text) return;
    if (holdsSecret(text)) {
      withheld.push(i);
      const names = logins.map((l) => l.secret_ref).join(', ');
      reply.push(`I left that message out: it holds a secret value. Name the login instead${names ? ` (known secret refs: ${names})` : ''}, and the run reads it at run time.`);
      return;
    }
    let m: RegExpExecArray | null;
    if ((m = /^(?:call it|name it|title(?: it)?:?)\s+(.+)$/i.exec(text))) {
      title = cap(m[1] as string);
      reply.push(`Titled it "${title}".`);
    } else if (/^(?:undo|remove the last (?:step|line))$/i.test(text)) {
      reply.push(steps.pop() ? 'Removed the last step.' : 'There is no step to remove.');
    } else if ((m = /^(?:(?:log|sign) ?in as|as)\s+(?:the\s+|an?\s+)?([\w-]+)(?:\s+user)?$/i.exec(text))) {
      const want = (m[1] as string).toLowerCase();
      const login = logins.find((l) => l.persona.toLowerCase() === want || l.id.toLowerCase() === want);
      if (login) {
        persona = login.persona;
        secretRef = login.secret_ref;
        reply.push(`Signs in as ${login.persona}. The credentials stay in the secret ${login.secret_ref}.`);
      } else {
        reply.push(`There is no login for ${want} in the knowledge graph.${logins.length ? ` Known: ${logins.map((l) => l.persona).join(', ')}.` : ' Run kaas-qa explore with a login first.'}`);
      }
    } else if ((m = /^(?:expect(?:s|ed)?(?: that)?|check(?: that)?|verify(?: that)?|assert(?: that)?|then)\s+(.+)$/i.exec(text)) || /\b(?:should|must)\b/i.test(text)) {
      const check = cap(clean(m ? (m[1] as string) : text));
      expectations.push(check);
      reply.push(`Added a check: ${check}.`);
    } else {
      const parts = text.split(/\s*(?:,\s*then|\bthen\b|;)\s+/i).map(clean).filter(Boolean).map(cap);
      steps.push(...parts);
      reply.push(parts.length === 1 ? `Added a step: ${parts[0]}.` : `Added ${parts.length} steps.`);
    }
  });

  if (!title) title = steps[0] ? cap(steps[0]) : '';
  const wanted = (input.id ?? '').trim().toLowerCase();
  const id = wanted && ID_PATTERN.test(wanted) ? wanted : slug(title);
  const path = `${TEST_DIR}/${id || 'new-test'}.qa.md`;
  const front = ['---', `id: ${id}`, `flow: ${s?.flow ?? id}`, ...(persona ? [`persona: ${persona}`] : []), '---'];
  const lines = [...front, `# ${title}`, ''];
  if (persona) lines.push('## Preconditions', '', `- Signed in as ${persona} with the secret ${secretRef ?? 'named in config'}`, '');
  lines.push('## Steps', '', ...steps.map((t, n) => `${n + 1}. ${t}`), '');
  lines.push('## Expectations', '', ...expectations.map((t) => `- ${t}`), '');
  const markdown = lines.join('\n');

  const errors: string[] = [];
  if (wanted && !ID_PATTERN.test(wanted)) errors.push('Use lowercase letters, numbers and dashes in the id.');
  if (!title) errors.push('Say what the test does, or pick a suggested test.');
  if (!steps.length) errors.push('Add at least one step.');
  if (!expectations.length) errors.push('Add at least one check, such as "expect the order number shows".');
  if (!errors.length) {
    try {
      parseQaMarkdown(markdown, path);
    } catch {
      errors.push('The compiler could not read this draft.');
    }
  }
  const before = id ? input.existing?.(id) : undefined;
  return {
    reply,
    id,
    path,
    title,
    markdown,
    exists: before !== undefined,
    diff: lineDiff(before ?? '', markdown),
    secrets: secretRef && persona ? [secretRef] : [],
    withheld,
    errors,
  };
}

/** A line diff by longest common subsequence: what approving changes in the file. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
  const b = after ? after.replace(/\n$/, '').split('\n') : [];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push({ op: ' ', text: a[i++] as string }), j++;
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ op: '-', text: a[i++] as string });
    else out.push({ op: '+', text: b[j++] as string });
  }
  while (i < n) out.push({ op: '-', text: a[i++] as string });
  while (j < m) out.push({ op: '+', text: b[j++] as string });
  return out;
}

/** The current text of qa/<id>.qa.md, or undefined. */
export function existingTest(store: Store, id: string): string | undefined {
  if (!ID_PATTERN.test(id)) return undefined;
  const file = join(store.root, TEST_DIR, `${id}.qa.md`);
  try {
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/tests',
  scope: 'run.read',
  handler: ({ store }) => ({
    body: { tests: testsOf(store).map((t) => ({ id: t.id, title: t.title, flow: t.flow, source: t.source, steps: t.steps.length, checks: t.expectations.length })) },
  }),
};
export default route;
