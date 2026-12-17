// Security and a11y page (ticket B10): /api/v1/security serves security and a11y findings worst first with counts
// by severity, and the page's view model groups and filters them. No scanner runs: findings are written by hand.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FindingV1 } from '../src/contracts/index.ts';
import { routeApi } from '../src/dashboard/api/index.ts';
import { securityView } from '../src/dashboard/api/routes/security.ts';
import { createStore } from '../src/dashboard/index.ts';
import { writeFindings } from '../src/modes/index.ts';
import { countsFor, filterFromSearch, groupBySeverity, severityTone, whereOf, type Finding, type SecurityData } from '../web/src/components/security/model.ts';

const f = (id: string, mode: FindingV1['mode'], severity: FindingV1['severity'], title: string, extra: Partial<FindingV1> = {}): FindingV1 => ({
  schema: 'finding.v1', id, run_id: 'run-1', mode, kind: mode === 'a11y' ? 'wcag' : 'zap-alert', severity, title, fingerprint: `${mode}:${id}`, evidence_refs: [], ...extra,
});

const FINDINGS = [
  f('s-info', 'security', 'info', 'Server leaks version'),
  f('a-major', 'a11y', 'major', 'Image has no alt text', { location: { url: 'http://localhost/home' } }),
  f('s-crit', 'security', 'critical', 'SQL error disclosed', { location: { url: 'http://localhost/search' } }),
  f('s-major', 'security', 'major', 'CSP header not set'),
  f('a-fixed', 'a11y', 'critical', 'Button has no name', { status: 'resolved' }),
  f('l-1', 'load', 'critical', 'Error rate broke the limit'),
];

function store() {
  const root = mkdtempSync(join(tmpdir(), 'kaas-web-security-'));
  writeFindings(root, FINDINGS);
  writeFindings(root, [f('s-other', 'security', 'minor', 'Cookie without SameSite', { run_id: 'run-2' })]);
  return createStore(root);
}

test('securityView keeps open security and a11y findings, worst first, and counts them per mode', () => {
  const v = securityView(FINDINGS);
  assert.deepEqual(v.findings.map((x) => x.id), ['s-crit', 'a-major', 's-major', 's-info']);
  assert.deepEqual(v.counts.security, { critical: 1, major: 1, minor: 0, info: 1 });
  assert.deepEqual(v.counts.a11y, { critical: 0, major: 1, minor: 0, info: 0 });
  assert.deepEqual(securityView(FINDINGS, { status: 'all' }).findings.map((x) => x.id), ['a-fixed', 's-crit', 'a-major', 's-major', 's-info']);
  const a11y = securityView(FINDINGS, { mode: 'a11y' });
  assert.deepEqual(a11y.modes, ['a11y']);
  assert.deepEqual(a11y.findings.map((x) => x.id), ['a-major']);
  assert.deepEqual(a11y.counts.security, { critical: 0, major: 0, minor: 0, info: 0 });
});

test('/api/v1/security answers from stored findings and filters by mode, run and status', async () => {
  const s = store();
  const all = (await routeApi(s, 'GET', '/api/v1/security')).body as SecurityData;
  assert.deepEqual(all.findings.map((x) => x.id), ['s-crit', 'a-major', 's-major', 's-other', 's-info']);
  const run2 = (await routeApi(s, 'GET', '/api/v1/security?run=run-2')).body as SecurityData;
  assert.deepEqual(run2.findings.map((x) => x.id), ['s-other']);
  const sec = (await routeApi(s, 'GET', '/api/v1/security?mode=security&status=all')).body as SecurityData;
  assert.equal(sec.findings.every((x) => x.mode === 'security'), true);
  assert.deepEqual((await routeApi(createStore(mkdtempSync(join(tmpdir(), 'kaas-web-sec-empty-'))), 'GET', '/api/v1/security')).body, {
    modes: ['security', 'a11y'],
    counts: { security: { critical: 0, major: 0, minor: 0, info: 0 }, a11y: { critical: 0, major: 0, minor: 0, info: 0 } },
    findings: [],
  });
});

test('/api/v1/security refuses an unknown mode, status or an unsafe run id with 400', async () => {
  const s = store();
  for (const q of ['mode=load', 'status=closed', 'run=..%2F..']) assert.equal((await routeApi(s, 'GET', `/api/v1/security?${q}`)).status, 400, q);
});

test('the view model groups by severity, filters by mode and sums counts for the filter', () => {
  const data = securityView(FINDINGS) as unknown as SecurityData;
  assert.deepEqual(groupBySeverity(data.findings).map((g) => [g.severity, g.findings.map((x) => x.id)]), [
    ['critical', ['s-crit']],
    ['major', ['a-major', 's-major']],
    ['info', ['s-info']],
  ]);
  assert.deepEqual(groupBySeverity(data.findings, 'a11y').map((g) => g.severity), ['major']);
  assert.deepEqual(countsFor(data, 'all'), { critical: 1, major: 2, minor: 0, info: 1 });
  assert.deepEqual(countsFor(data, 'a11y'), { critical: 0, major: 1, minor: 0, info: 0 });
  assert.equal(severityTone('critical'), 'bad');
  assert.equal(severityTone('major'), 'warn');
  assert.equal(severityTone('info'), 'mute');
  assert.equal(filterFromSearch('?mode=a11y'), 'a11y');
  assert.equal(filterFromSearch('?mode=load'), 'all');
  assert.equal(filterFromSearch(''), 'all');
  assert.equal(whereOf(data.findings[0] as Finding), 'http://localhost/search');
  assert.equal(whereOf({ location: { endpoint: 'GET /x' } }), 'GET /x');
  assert.equal(whereOf({}), '');
});

test('the security page is a nav item with mode filter links, and its script is a file that never writes markup', () => {
  const page = readFileSync('web/src/pages/security/index.astro', 'utf8');
  assert.match(page, /export const nav = \{ label: 'Security and a11y', order: 95, icon: 'shield' \}/);
  assert.match(page, /<SecurityView \/>/);
  const view = readFileSync('web/src/components/security/SecurityView.astro', 'utf8');
  assert.match(view, /<script src="\.\/page\.ts"><\/script>/);
  assert.match(view, /href: '\?mode=a11y'/);
  const script = readFileSync('web/src/components/security/page.ts', 'utf8');
  assert.match(script, /getJson<SecurityData>\('security'\)/);
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|\.style\b|setAttribute\('style'/);
});
