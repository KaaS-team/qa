/** Coverage risk: rank knowledge-graph features by recent change and missing tests. */
import { execFileSync } from 'node:child_process';
import type { KnowledgeV1 } from '../contracts/knowledge.v1.ts';
import type { TestV1 } from '../contracts/test.v1.ts';

export interface RiskItem {
  feature: string;
  name: string;
  commits: number;
  tests: number;
  score: number;
}

/** Parses `git log --name-only --pretty=format:@@%H` into one file list per commit. */
export function parseGitLog(text: string): string[][] {
  return text
    .split('@@')
    .map((chunk) => chunk.split('\n').slice(1).map((l) => l.trim()).filter(Boolean))
    .filter((files) => files.length > 0);
}

export function readGitLog(cwd: string, sinceDays = 90): string[][] {
  const out = execFileSync('git', ['log', `--since=${sinceDays}.days`, '--name-only', '--pretty=format:@@%H'], {
    cwd,
    encoding: 'utf8',
  });
  return parseGitLog(out);
}

function words(path: string): string[] {
  return path.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function featureTokens(k: KnowledgeV1, featureId: string, name: string): string[] {
  const feature = k.features.find((f) => f.id === featureId);
  const routes = (feature?.routes ?? []).map((id) => k.routes.find((r) => r.id === id)?.path ?? '');
  const raw = [...words(featureId), ...words(name), ...routes.flatMap((p) => p.split('/').filter((s) => !s.startsWith(':') && !s.startsWith('[')).flatMap(words))];
  return [...new Set(raw)].filter((t) => t.length > 2);
}

export function rankRisk(knowledge: KnowledgeV1, tests: TestV1[], commits: string[][]): RiskItem[] {
  const items = knowledge.features.map((f): RiskItem => {
    const tokens = featureTokens(knowledge, f.id, f.name);
    const changed = commits.filter((files) => files.some((file) => words(file).some((w) => tokens.includes(w)))).length;
    const keys = new Set([f.id.toLowerCase(), f.name.toLowerCase()]);
    const covering = tests.filter((t) => keys.has(t.flow.toLowerCase())).length;
    return { feature: f.id, name: f.name, commits: changed, tests: covering, score: (changed + 1) / (covering + 1) };
  });
  return items.sort((a, b) => b.score - a.score || a.feature.localeCompare(b.feature));
}

export function renderTodo(items: RiskItem[]): string {
  const lines = items.map((i) => {
    const action = i.tests === 0 ? 'Write a test' : 'Review the tests';
    return `- [ ] ${action} for ${i.name} (${i.feature}): ${i.commits} recent commits, ${i.tests} tests, risk ${i.score.toFixed(2)}`;
  });
  return `${['# Coverage risk todo', '', ...lines].join('\n')}\n`;
}
