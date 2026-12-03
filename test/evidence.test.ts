// Evidence bundle: valid evidence.v1, redaction hook runs, viewer is static and escaped.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validate } from '../src/contracts/index.ts';
import { attachPage, EvidenceRecorder, type PageLike, type RequestLike } from '../src/evidence/index.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-ev-'));

test('records a step with screenshot, console, network, trace and video', () => {
  const dir = tmp();
  const src = tmp();
  writeFileSync(join(src, 'trace.zip'), 'zip');
  writeFileSync(join(src, 'video.webm'), 'vid');
  const rec = new EvidenceRecorder({ dir, runId: 'r1', testId: 't1' });
  rec.startStep('Open the home page');
  rec.console('error', 'boom');
  rec.network('GET', 'https://x.test/', 200, 12.4);
  rec.capture(new Uint8Array([1, 2, 3]), '<p>hi</p>');
  rec.setTrace(join(src, 'trace.zip'));
  rec.setVideo(join(src, 'video.webm'));
  const bundle = rec.finish();
  assert.deepEqual(validate('evidence.v1', JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))), []);
  assert.equal(bundle.steps[0]?.screenshot_path, 'steps/0.png');
  assert.equal(bundle.steps[0]?.network[0]?.duration_ms, 12);
  for (const f of ['steps/0.png', 'steps/0.html', 'trace.zip', 'video.webm', 'viewer.html']) {
    assert.ok(existsSync(join(dir, f)), f);
  }
});

test('redaction hook scrubs console and urls before storage', () => {
  const dir = tmp();
  const rec = new EvidenceRecorder({ dir, runId: 'r1', testId: 't1', redact: (s) => s.replace(/tok_\w+/g, '[redacted]') });
  rec.startStep('Log in');
  rec.console('log', 'token tok_abc123');
  rec.network('GET', 'https://x.test/?k=tok_abc123');
  rec.finish();
  const index = readFileSync(join(dir, 'index.json'), 'utf8');
  assert.ok(!index.includes('tok_abc123'));
  assert.equal(JSON.parse(index).steps[0].network[0].redacted, true);
});

test('viewer escapes page text and uses no scripts', () => {
  const dir = tmp();
  const rec = new EvidenceRecorder({ dir, runId: 'r1', testId: 't1' });
  rec.startStep('<script>alert(1)</script>');
  rec.finish();
  const html = readFileSync(join(dir, 'viewer.html'), 'utf8');
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('recording before startStep fails clearly', () => {
  const rec = new EvidenceRecorder({ dir: tmp(), runId: 'r', testId: 't' });
  assert.throws(() => rec.console('log', 'x'), /startStep/);
});

test('the sample bundle under reports/cloud/Q2 is valid and has its viewer', () => {
  const dir = new URL('../reports/cloud/Q2/sample-bundle/', import.meta.url).pathname;
  assert.deepEqual(validate('evidence.v1', JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))), []);
  assert.ok(existsSync(join(dir, 'viewer.html')));
});

test('a failed request keeps the status when the browser still has its response', async () => {
  const on: Record<string, (req: RequestLike) => void> = {};
  const seen: [string, number | undefined][] = [];
  attachPage({ on: (event: string, fn: (req: RequestLike) => void) => (on[event] = fn) } as unknown as PageLike, {
    console: () => {},
    network: (_method, url, status) => seen.push([url, status]),
  });
  on['requestfailed']?.({ method: () => 'GET', url: () => '/missing', response: async () => ({ status: () => 404 }) });
  on['requestfailed']?.({ method: () => 'GET', url: () => '/dead', response: async () => null });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, [['/missing', 404], ['/dead', undefined]]);
});
