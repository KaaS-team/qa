/** CI entry: starts the saas pack fixture, fuzzes its API with Schemathesis, prints findings. Run by .github/workflows/fuzz.yml. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFuzz } from './fuzz.ts';

const obj = { type: 'object', additionalProperties: true };
const post = (summary: string, props: Record<string, unknown>) => ({
  summary,
  requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: props } } } },
  responses: { '200': { description: 'ok', content: { 'application/json': { schema: obj } } }, '400': { description: 'bad' }, '401': { description: 'no' }, '403': { description: 'no' }, '404': { description: 'none' }, '409': { description: 'conflict' }, '422': { description: 'bad' } },
});
const orgId = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };

export const SAAS_SPEC = {
  openapi: '3.0.3',
  info: { title: 'saas pack fixture', version: '1' },
  paths: {
    '/api/signup': { post: post('Sign up', { email: { type: 'string' }, password: { type: 'string' } }) },
    '/api/login': { post: post('Log in', { email: { type: 'string' }, password: { type: 'string' } }) },
    '/api/verify': { post: post('Verify', { token: { type: 'string' } }) },
    '/api/orgs/{id}/members': { get: { parameters: [orgId], responses: { default: { description: 'any' } } } },
    '/api/orgs/{id}/billing': { get: { parameters: [orgId], responses: { default: { description: 'any' } } } },
  },
};

const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-fuzz-pack-'));
const spec = join(dir, 'openapi.json');
writeFileSync(spec, JSON.stringify(SAAS_SPEC));
// Loaded by a computed path: packs/ sits outside the build's rootDir, and this script only runs from source in CI.
const packs = '../../packs/index.ts';
const { startPackFixture } = (await import(packs)) as { startPackFixture: (n: 'saas') => Promise<{ url: string; close: () => Promise<void> }> };
const app = await startPackFixture('saas');
try {
  const r = await runFuzz(process.cwd(), { spec, baseUrl: app.url, runId: 'fuzz-saas-pack', maxExamples: 25 });
  for (const f of r.findings) console.log(`${f.severity} ${f.kind} ${f.title}`);
  console.log(`${r.findings.length} finding(s) in run ${r.runId}`);
} finally {
  await app.close();
}
