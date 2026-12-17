/** Explore: crawl, name features (model optional), propose draft flows, write knowledge.v1 and drafts. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validate } from '../contracts/index.ts';
import type { KnowledgeV1 } from '../contracts/knowledge.v1.ts';
import type { ModelClient } from '../runner/model.ts';
import type { CrawledRoute, PageFetcher } from './crawl.ts';
import { scoutCrawl } from './scouts.ts';

export interface ExploreOptions {
  url: string;
  login?: string;
  budget?: number;
  /** Where .kaas-qa/ lives. */
  cwd: string;
  fetcher?: PageFetcher;
  /** Names features and proposes flows. Without one, names come from page titles and forms. */
  model?: ModelClient;
  now?: () => Date;
  /** Parallel scouts that each crawl a share of the first-level links. Default 1, the plain crawl. */
  scouts?: number;
  /** A verifier re-fetches every route and drops the ones that do not answer. Default off. */
  verify?: boolean;
}

export interface DraftFlow {
  id: string;
  title: string;
  routes: string[];
  steps: string[];
  expectations: string[];
}

export interface ExploreResult {
  knowledge: KnowledgeV1;
  drafts: DraftFlow[];
  truncated: boolean;
  files: string[];
}

interface Naming {
  features: Array<{ id: string; name: string; routes: string[] }>;
  flows: DraftFlow[];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';

/** Candidates the code finds on its own: one per form, one per login-walled route. */
function deterministicNaming(routes: CrawledRoute[]): Naming {
  const features: Naming['features'] = [];
  const flows: DraftFlow[] = [];
  for (const r of routes) {
    r.info.forms.forEach((f, i) => {
      const name = r.isLogin && f.hasPassword ? 'Sign in' : `${f.submit} on ${r.title || r.path}`;
      const id = slug(`${name}-${r.id}${i ? `-${i}` : ''}`);
      features.push({ id, name, routes: [r.id] });
      flows.push({
        id,
        title: name,
        routes: [r.id],
        steps: [`Open ${r.path}`, ...f.fields.map((x) => `Fill in ${x}`), `Click ${f.submit}`],
        expectations: ['The page responds without an error'],
      });
    });
  }
  return { features, flows };
}

function summary(routes: CrawledRoute[]): string {
  return JSON.stringify(
    routes.map((r) => ({
      id: r.id,
      path: r.path,
      title: r.title,
      requires_login: r.requiresLogin,
      forms: r.info.forms.map((f) => ({ submit: f.submit, fields: f.fields })),
      buttons: r.info.buttons,
    })),
  );
}

export function namingPrompt(routes: CrawledRoute[]): string {
  return [
    'You name the features of a web app and propose user flows to test.',
    'Reply with JSON only: {"features":[{"id","name","routes":[routeId]}],"flows":[{"id","title","routes":[routeId],"steps":[string],"expectations":[string]}]}.',
    'Use only the route ids given. Ids are lowercase words joined by dashes. Plain English steps.',
    `Routes: ${summary(routes)}`,
  ].join('\n');
}

/** Accepts model output only when it is well formed and refers to real routes; otherwise returns null. */
export function parseNaming(text: string, routeIds: Set<string>): Naming | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
  const o = raw as { features?: unknown; flows?: unknown };
  const strs = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null);
  const idOk = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(v);
  if (!Array.isArray(o.features) || !Array.isArray(o.flows)) return null;
  const features: Naming['features'] = [];
  for (const f of o.features as Array<Record<string, unknown>>) {
    const routes = strs(f?.routes);
    if (!idOk(f?.id) || typeof f.name !== 'string' || !f.name || !routes || routes.some((r) => !routeIds.has(r))) return null;
    features.push({ id: f.id, name: f.name, routes });
  }
  const flows: DraftFlow[] = [];
  for (const f of o.flows as Array<Record<string, unknown>>) {
    const routes = strs(f?.routes);
    const steps = strs(f?.steps);
    const expectations = strs(f?.expectations);
    if (!idOk(f?.id) || typeof f.title !== 'string' || !f.title || !routes || !steps?.length || !expectations?.length) return null;
    if (routes.some((r) => !routeIds.has(r))) return null;
    flows.push({ id: f.id, title: f.title, routes, steps, expectations });
  }
  return { features, flows };
}

export function draftMarkdown(flow: DraftFlow, base: string): string {
  return [
    '---',
    `id: ${flow.id}`,
    'status: draft',
    `flow: ${flow.title}`,
    '---',
    '',
    `# ${flow.title}`,
    '',
    `Draft written by kaas-qa explore from ${base}. Review it, then remove "status: draft".`,
    '',
    '## Steps',
    '',
    ...flow.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    '## Expect',
    '',
    ...flow.expectations.map((e) => `- ${e}`),
    '',
  ].join('\n');
}

export async function explore(opts: ExploreOptions): Promise<ExploreResult> {
  const budget = opts.budget ?? 25;
  const result = await scoutCrawl(opts.url, { budget, fetcher: opts.fetcher, scouts: opts.scouts, verify: opts.verify });
  const routes = result.routes;
  const ids = new Set(routes.map((r) => r.id));

  let naming = deterministicNaming(routes);
  if (opts.model && routes.length > 0) {
    try {
      const reply = await opts.model.complete({ prompt: namingPrompt(routes) });
      naming = parseNaming(reply.text, ids) ?? naming;
    } catch {
      // The crawl is still valid without names from a model.
    }
  }

  const logins: KnowledgeV1['logins'] = [];
  const loginRoute = routes.find((r) => r.isLogin);
  if (opts.login && loginRoute) {
    const persona = slug(opts.login);
    logins.push({ id: persona, persona, route: loginRoute.id, secret_ref: `QA_${persona.toUpperCase().replace(/-/g, '_')}_LOGIN` });
  }

  const knowledge: KnowledgeV1 = {
    schema: 'knowledge.v1',
    app: new URL(opts.url).host.replace(/[^a-z0-9.-]/gi, '-'),
    generated_at: (opts.now?.() ?? new Date()).toISOString(),
    routes: routes.map((r) => ({
      id: r.id,
      path: r.path,
      ...(r.title ? { title: r.title } : {}),
      ...(r.requiresLogin ? { requires_login: true } : {}),
    })),
    features: naming.features,
    logins,
    edges: result.edges,
  };
  const errors = validate('knowledge.v1', knowledge);
  if (errors.length > 0) throw new Error(`explore produced an invalid knowledge graph: ${errors.join('; ')}`);

  const kdir = join(opts.cwd, '.kaas-qa', 'knowledge');
  const tdir = join(opts.cwd, '.kaas-qa', 'tests');
  mkdirSync(kdir, { recursive: true });
  mkdirSync(tdir, { recursive: true });
  const files: string[] = [];
  const kfile = join(kdir, 'knowledge.json');
  writeFileSync(kfile, `${JSON.stringify(knowledge, null, 2)}\n`);
  files.push(kfile);
  for (const flow of naming.flows) {
    const f = join(tdir, `${flow.id}.draft.qa.md`);
    writeFileSync(f, draftMarkdown(flow, opts.url));
    files.push(f);
  }
  return { knowledge, drafts: naming.flows, truncated: result.truncated, files };
}
