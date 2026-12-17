// fuzz: a fake `st` emits a recorded JUnit report; failures become fingerprinted api findings, auth headers stay
// out of argv, and a missing tool or a report-less crash is a clear error.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseJunit, runFuzz, toFindings, workspaceSpec } from '../src/api/index.ts';
import fuzz from '../src/cli/commands/fuzz.ts';
import fuzzTool from '../src/mcp/tools/fuzz.ts';
import { readFindings } from '../src/modes/index.ts';
import { setWorkspace } from '../src/mcp/workspace.ts';

const REPORT = `<?xml version="1.0"?>
<testsuites><testsuite name="schemathesis" tests="5" failures="4">
<testcase name="GET /users/{id}"><failure message="Server error">- Server error

[500] Internal Server Error</failure></testcase>
<testcase name="POST /orders"><failure message="Response violates schema">Response violates schema: &apos;total&apos; is a required property</failure></testcase>
<testcase name="POST /orders"><failure message="Response violates schema">Response violates schema: another example</failure></testcase>
<testcase name="GET /slow"><failure message="Response time">Response time exceeded the limit of 500ms</failure></testcase>
<testcase name="DELETE /users/{id}"><failure message="Undocumented HTTP status code">Undocumented HTTP status code: 418</failure></testcase>
<testcase name="GET /ok"/>
</testsuite></testsuites>`;

function setup(script: string) {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-fuzz-'));
  const bin = join(dir, 'st');
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  const cwd = join(dir, 'project');
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'openapi.json'), '{}');
  return { dir, bin, cwd, env: { ...process.env, KAAS_QA_SCHEMATHESIS_BIN: bin } };
}
// Writes the report into the directory after --report-dir, and records argv and the config file text.
const fake = (code: number, log: string) => `#!/bin/sh
echo "$@" > ${log}.argv
dir=""; cfg=""
while [ $# -gt 0 ]; do case "$1" in --report-dir) dir="$2";; --config-file) cfg="$2";; esac; shift; done
[ -n "$cfg" ] && cat "$cfg" > ${log}.cfg
cat > "$dir/junit.xml" <<'XML'
${REPORT}
XML
exit ${code}
`;

test('parseJunit reads failures, classifies them and skips passing cases', () => {
  const f = parseJunit(REPORT);
  assert.deepEqual(f.map((x) => [x.method, x.path, x.kind]), [
    ['GET', '/users/{id}', 'server-error'],
    ['POST', '/orders', 'schema-mismatch'],
    ['POST', '/orders', 'schema-mismatch'],
    ['GET', '/slow', 'response-time'],
    ['DELETE', '/users/{id}', 'status-code'],
  ]);
  assert.match(f[1]!.message, /'total' is a required property/);
});

test('toFindings dedupes by method, path and check and fingerprints them', () => {
  const list = toFindings(parseJunit(REPORT), 'run-x');
  assert.equal(list.length, 4);
  assert.equal(list.find((f) => f.kind === 'server-error')!.fingerprint, 'api:GET /users/{id}:not_a_server_error');
  assert.ok(list.every((f) => f.mode === 'api' && f.location?.endpoint));
});

test('runFuzz with a fake st stores findings; headers reach st only through a config file', async () => {
  const s = setup('');
  const log = join(s.dir, 'log');
  writeFileSync(s.bin, fake(1, log));
  writeFileSync(join(s.cwd, 'headers.json'), JSON.stringify({ Authorization: 'Bearer s3cret-token' }));
  writeFileSync(join(s.cwd, 'kaas-qa.config.json'), JSON.stringify({ fuzz: { auth_headers_file: 'headers.json', allowHosts: [{ host: '127.0.0.1:1', allowPrivate: true }] } }));
  const r = await runFuzz(s.cwd, { spec: 'openapi.json', baseUrl: 'http://127.0.0.1:1', runId: 'run-a', env: s.env });
  assert.equal(r.findings.length, 4);
  assert.equal(readFindings(s.cwd, 'run-a').length, 4);
  assert.doesNotMatch(readFileSync(`${log}.argv`, 'utf8'), /s3cret/);
  assert.match(readFileSync(`${log}.cfg`, 'utf8'), /"Authorization" = "Bearer s3cret-token"/);
  assert.doesNotMatch(JSON.stringify(readFindings(s.cwd)), /s3cret/);
});

test('a header value that echoes into a failure message is scrubbed from the finding', () => {
  const [f] = toFindings([{ method: 'GET', path: '/a', kind: 'server-error', check: 'not_a_server_error', message: 'sent Bearer s3cret-token' }], 'r', ['Bearer s3cret-token']);
  assert.doesNotMatch(f!.detail ?? '', /s3cret/);
});

test('a clean report is exit 0; a missing tool and a report-less crash are clear errors', async () => {
  const s = setup('');
  const log = join(s.dir, 'log');
  writeFileSync(join(s.cwd, 'kaas-qa.config.json'), JSON.stringify({ fuzz: { allowHosts: ['x.test'] } }));
  const resolver = async () => ['93.184.216.34'];
  writeFileSync(s.bin, `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --report-dir ] && d="$2"; shift; done\necho '<testsuites/>' > "$d/junit.xml"\n`);
  assert.equal((await runFuzz(s.cwd, { spec: 'openapi.json', baseUrl: 'http://x.test', env: s.env, resolver })).findings.length, 0);
  writeFileSync(s.bin, `#!/bin/sh\necho boom >&2\nexit 3\n`);
  await assert.rejects(runFuzz(s.cwd, { spec: 'openapi.json', baseUrl: 'http://x.test', env: s.env, resolver }), /exited 3 without a report.*boom/s);
  await assert.rejects(runFuzz(s.cwd, { spec: 'openapi.json', baseUrl: 'http://x.test', env: { PATH: '' }, resolver }), /schemathesis is not installed/);
  void log;
});

test('the command prints usage, needs both flags, and exits 1 when it finds something', async () => {
  const s = setup('');
  writeFileSync(s.bin, fake(1, join(s.dir, 'log')));
  writeFileSync(join(s.cwd, 'kaas-qa.config.json'), JSON.stringify({ fuzz: { allowHosts: [{ host: 'x.test', allowPrivate: true }] } }));
  const lines: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd: s.cwd, out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) });
  assert.equal(await fuzz.run(ctx(['--help'])), 0);
  assert.match(lines[0]!, /^usage: kaas-qa fuzz/);
  assert.equal(await fuzz.run(ctx(['--spec', 'openapi.json'])), 2);
  const saved = process.env['KAAS_QA_SCHEMATHESIS_BIN'];
  process.env['KAAS_QA_SCHEMATHESIS_BIN'] = s.bin;
  try {
    assert.equal(await fuzz.run(ctx(['--spec', 'openapi.json', '--base-url', 'http://x.test', '--run', 'run-b'])), 1);
  } finally {
    if (saved === undefined) delete process.env['KAAS_QA_SCHEMATHESIS_BIN'];
    else process.env['KAAS_QA_SCHEMATHESIS_BIN'] = saved;
  }
  assert.ok(lines.some((l) => l.includes('GET /users/{id}')));
});

test('the MCP tool refuses a spec path outside the project', async () => {
  assert.equal(workspaceSpec('https://x.test/openapi.json'), 'https://x.test/openapi.json');
  assert.throws(() => workspaceSpec('/etc/passwd'));
  assert.throws(() => workspaceSpec('../secrets.json'));
  setWorkspace(mkdtempSync(join(tmpdir(), 'kaas-qa-fuzz-ws-')));
  await assert.rejects(fuzzTool.handler({ spec: '../x', base_url: 'http://x.test' }), /inside the project/);
});
