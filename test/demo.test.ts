// The live demo nightly: its workflow runs every mode, reads the Langfuse trace back, and never runs on a pull request.
// Browsers, k6, ZAP and Docker do not run here, so this pins the workflow's shape and runs the trace proof against a fake Langfuse.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;
const schema = JSON.parse(readFileSync(join(root, 'schemas', 'finding.v1.json'), 'utf8')) as { $defs: { FindingMode: { enum: string[] } } };
const MODES = schema.$defs.FindingMode.enum;

function workflow(): string {
  for (const dir of ['.github/workflows', 'ci/workflows']) {
    const path = join(root, dir, 'demo.yml');
    if (existsSync(path)) return readFileSync(path, 'utf8');
  }
  assert.fail('demo.yml is in neither .github/workflows nor ci/workflows');
}

/** The command each mode runs in the workflow. A mode with no entry has no demo step yet (mobile needs an emulator, a11y has no case). */
const STEP: Record<string, string> = {
  web: 'node docs/demo/loop.ts',
  api: 'node docs/demo/modes.ts api',
  load: 'node docs/demo/modes.ts load',
  visual: 'node docs/demo/modes.ts visual',
  security: 'node docs/demo/modes.ts security',
  'llm-eval': 'node docs/demo/modes.ts llm-eval',
  voice: 'node docs/demo/modes.ts voice',
};
const NO_STEP = ['mobile', 'a11y'];

test('every mode runs in the workflow, or is named as having no demo step yet', () => {
  assert.deepEqual([...Object.keys(STEP), ...NO_STEP].sort(), [...MODES].sort());
  const flow = workflow();
  for (const [mode, command] of Object.entries(STEP)) assert.ok(flow.includes(`run: ${command}\n`), `${mode}: the workflow never runs "${command}"`);
  for (const mode of NO_STEP) assert.ok(!flow.includes(`modes.ts ${mode}`), `${mode} has a step now; remove it from NO_STEP`);
});

test('the workflow runs on schedule and workflow_dispatch only', () => {
  const on = /^on:\n((?:\s+.*\n)+?)(?=\S)/m.exec(workflow())?.[1] ?? '';
  assert.match(on, /^\s+schedule:/m);
  assert.match(on, /^\s+workflow_dispatch:/m);
  assert.doesNotMatch(on, /pull_request|push/);
});

test('the workflow starts Langfuse with seeded keys from key files and reads the trace back', () => {
  const flow = workflow();
  assert.match(flow, /docker compose -f deploy\/compose\/compose\.yml -f docs\/demo\/langfuse\.compose\.yml up/);
  assert.match(flow, /LANGFUSE_INIT_PROJECT_PUBLIC_KEY="\$\(cat /);
  assert.match(flow, /LANGFUSE_INIT_PROJECT_SECRET_KEY="\$\(cat /);
  assert.match(flow, /node docs\/demo\/trace\.ts .*--public-key-file .*--secret-key-file /);
  assert.match(flow, /::add-mask::/);
  const override = readFileSync(join(root, 'docs/demo/langfuse.compose.yml'), 'utf8');
  assert.match(override, /LANGFUSE_INIT_PROJECT_PUBLIC_KEY: \$\{LANGFUSE_INIT_PROJECT_PUBLIC_KEY:\?/);
  assert.match(override, /LANGFUSE_INIT_PROJECT_SECRET_KEY: \$\{LANGFUSE_INIT_PROJECT_SECRET_KEY:\?/);
});

test('the workflow never echoes a key and makes no paid model call', () => {
  const flow = workflow();
  assert.doesNotMatch(flow, /echo (?!"::add-mask::)[^\n]*\$\{?(pk|sk)\b/);
  assert.doesNotMatch(flow, /set -x/);
  assert.doesNotMatch(flow, /ANTHROPIC|claude -p/);
});

test('the workflow publishes the demo workspace', () => {
  assert.match(workflow(), /upload-artifact@[\s\S]*path: demo-workspace\//);
});

/** A fake Langfuse: accepts spans on the OTLP path and serves the trace with the observations it saw, keeping `drop` of them back. */
function fakeLangfuse(drop: number) {
  const spans: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/api/public/otel/v1/traces') {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as { resourceSpans: { scopeSpans: { spans: { traceId: string; spanId: string }[] }[] }[] };
        for (const r of body.resourceSpans) for (const s of r.scopeSpans) for (const sp of s.spans) spans.push(`${sp.traceId}:${sp.spanId}`);
        return void res.writeHead(200).end('{}');
      }
      const id = /^\/api\/public\/traces\/(\w+)$/.exec(req.url ?? '')?.[1];
      const mine = spans.filter((s) => s.startsWith(`${id}:`)).slice(drop);
      if (!id || mine.length === 0) return void res.writeHead(404).end('{}');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, observations: mine }));
    });
  });
  return new Promise<{ url: string; spans: string[]; close: () => void }>((ok) =>
    server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, spans, close: () => (server.close(), server.closeAllConnections()) })),
  );
}

/** Async on purpose: the fake Langfuse lives in this process and must keep answering while the script runs. */
function runTrace(host: string, calls: number): Promise<{ code: number | null; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-demo-trace-'));
  writeFileSync(join(dir, 'pub'), 'pk-lf-test');
  writeFileSync(join(dir, 'sec'), 'sk-lf-test');
  return new Promise((ok) =>
    execFile('node', [join(root, 'docs/demo/trace.ts'), '--host', host, '--public-key-file', 'pub', '--secret-key-file', 'sec', '--calls', String(calls), '--wait-s', '3'], { cwd: dir }, (err, stdout, stderr) =>
      ok({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    ),
  );
}

test('trace.ts passes when the trace holds one observation per model call, and never prints a key', async () => {
  const lf = await fakeLangfuse(0);
  try {
    const r = await runTrace(lf.url, 3);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /3 observations for 3 model calls/);
    assert.doesNotMatch(r.out, /pk-lf-test|sk-lf-test/);
    assert.equal(lf.spans.length, 3);
    assert.equal(new Set(lf.spans.map((s) => s.split(':')[0])).size, 1);
  } finally {
    lf.close();
  }
});

test('trace.ts fails when an observation is missing', async () => {
  const lf = await fakeLangfuse(1);
  try {
    const r = await runTrace(lf.url, 3);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /expected 3 observations, found 2/);
  } finally {
    lf.close();
  }
});

test('the demo cases exist and are real files', () => {
  for (const f of ['api/openapi.json', 'load/case.json', 'visual/baseline/home.png', 'visual/actual/home.png', 'security/case.json', 'llm-eval/promptfooconfig.yaml', 'voice/scenario.json']) {
    assert.ok(existsSync(join(root, 'docs/demo', f)), f);
  }
  execFileSync('node', ['-e', `JSON.parse(require('fs').readFileSync(${JSON.stringify(join(root, 'docs/demo/api/openapi.json'))},'utf8'))`]);
});
