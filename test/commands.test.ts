// WQ2: init writes the packs, compile handles data and email steps, heal lists and applies heals, verdict reads a
// local diff, and the MCP run, compile, heal and verdict tools do the same through the MCP protocol.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import compileCommand from '../src/cli/commands/compile.ts';
import healCommand from '../src/cli/commands/heal.ts';
import initCommand from '../src/cli/commands/init.ts';
import { parseRunArgs } from '../src/cli/commands/run.ts';
import verdictCommand from '../src/cli/commands/verdict.ts';
import { packNames } from '../src/cli/ops/init.ts';
import type { Command } from '../src/cli/types.ts';
import { compileTestSpec, EMAIL_HELPER, INBOX_ENV, SECRET_FIELD_HELPER } from '../src/compile/index.ts';
import { validate, type RunV1 } from '../src/contracts/index.ts';
import { healLocator, writeHealArtifacts } from '../src/heal/index.ts';
import { setRunDeps } from '../src/mcp/jobs.ts';
import { handleMessage, type Session } from '../src/mcp/protocol.ts';
import { scopesFor } from '../src/mcp/server.ts';
import { getRun, setWorkspace } from '../src/mcp/workspace.ts';
import { CACHE_MODES } from '../src/replay/index.ts';
import { findTests, recordingPath, STATE_DIR } from '../src/runner/run.ts';
import { compileSpec, locatorExpr } from '../src/runner/spec.ts';
import { parseQaMarkdown } from '../src/runner/markdown.ts';
import type { Locator, RecordedAction, Recording } from '../src/runner/types.ts';
import { FakeDriver } from '../tests/fixtures/fake-driver.ts';
import { ScriptedModelClient, contactScript } from '../tests/fixtures/scripted-model.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

const root = new URL('..', import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-qa-cmd-'));

async function cli(command: Command, cwd: string, ...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await command.run({ argv, cwd, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const writer: Session = { scopes: scopesFor('write') };
const reader: Session = { scopes: scopesFor('read') };
let n = 0;
async function tool(session: Session, name: string, args: Record<string, unknown> = {}) {
  const r = (await handleMessage({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }, session)) as {
    result?: { content: { text: string }[]; isError: boolean };
  };
  const text = r.result?.content[0]?.text ?? '';
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { isError: r.result?.isError ?? true, data };
}

function write(cwd: string, rel: string, body: string): void {
  mkdirSync(dirname(join(cwd, rel)), { recursive: true });
  writeFileSync(join(cwd, rel), body);
}

// ---------- init ----------

test('init writes the config, a first test and the chosen pack, and keeps what exists', async () => {
  const cwd = tmp();
  const r = await cli(initCommand, cwd, '--pack', 'saas');
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(cwd, 'kaas-qa.config.json')));
  assert.ok(existsSync(join(cwd, 'qa/home-loads.qa.md')));
  const packTests = readdirSync(join(root, 'packs/saas/tests')).filter((f) => f.endsWith('.qa.md'));
  assert.ok(packTests.length > 0);
  for (const f of packTests) assert.equal(readFileSync(join(cwd, 'qa/packs/saas', f), 'utf8'), readFileSync(join(root, 'packs/saas/tests', f), 'utf8'));
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'qa/packs/saas/data.json'), 'utf8')), JSON.parse(readFileSync(join(root, 'packs/saas/data.json'), 'utf8')));
  assert.equal(findTests(['qa'], cwd).length, packTests.length + 1, 'every written test parses');

  writeFileSync(join(cwd, 'qa/home-loads.qa.md'), '# mine\n');
  const again = await cli(initCommand, cwd, '--pack', 'all');
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /kept {2}qa\/home-loads\.qa\.md/);
  assert.equal(readFileSync(join(cwd, 'qa/home-loads.qa.md'), 'utf8'), '# mine\n');
  for (const p of packNames()) assert.ok(existsSync(join(cwd, 'qa/packs', p, 'data.json')), `${p} written by --pack all`);
  assert.deepEqual(packNames(), ['ecommerce', 'fintech', 'saas']);

  const bad = await cli(initCommand, tmp(), '--pack', 'nope');
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Unknown pack: nope/);
});

// ---------- compile ----------

const SIGNUP = `---
id: signup
flow: onboarding
---
# Sign up and verify

## Steps

1. Enter {{data.owner.email}} as the email
2. Enter the password (data: owner.password)
3. Open the latest email to the owner and click the verify link

## Expectations

- The page greets {{data.owner.org}}
`;

const box = (name: string): Locator => ({ kind: 'role', role: 'textbox', name });
const signupRecording: Recording = {
  test_id: 'signup',
  source: 'qa/signup.qa.md',
  title: 'Sign up and verify',
  steps: [
    { text: 'Enter {{data.owner.email}} as the email', kind: 'step', actions: [{ action: 'fill', locator: box('Email'), value: 'owner@staging.acme.test' }] },
    { text: 'Enter the password', kind: 'step', actions: [{ action: 'fill', locator: box('Password'), value: 'correct-horse-1' }] },
    { text: 'Open the latest email to the owner and click the verify link', kind: 'step', actions: [{ action: 'goto', path: '/verify?t=1' }] },
    { text: 'The page greets {{data.owner.org}}', kind: 'expectation', actions: [{ action: 'expect_text', locator: { kind: 'role', role: 'heading' }, text: 'Acme' }] },
  ],
};

function signupWorkspace(): string {
  const cwd = tmp();
  write(cwd, 'qa/signup.qa.md', SIGNUP);
  write(cwd, 'qa/data.json', readFileSync(join(root, 'packs/saas/data.json'), 'utf8'));
  write(cwd, join(STATE_DIR, 'recordings', 'signup.json'), JSON.stringify(signupRecording));
  return cwd;
}

test('compile turns {{data}} and (data:) values into data reads and the email step into an inbox read', async () => {
  const cwd = signupWorkspace();
  const r = await cli(compileCommand, cwd, 'qa', '--env', 'staging');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /wrote qa\/specs\/signup\.spec\.ts/);
  const spec = readFileSync(join(cwd, 'qa/specs/signup.spec.ts'), 'utf8');
  assert.match(spec, /"owner\.email": "owner@staging\.acme\.test",/, 'the staging override applies');
  assert.match(spec, /"owner\.password": "correct-horse-1",/);
  assert.match(spec, /getByRole\("textbox", \{ name: "Email", exact: true \}\)\.fill\(data\["owner\.email"\]\);/);
  assert.match(spec, /\(await appField\(page\.getByRole\("textbox", \{ name: "Password", exact: true \}\), baseURL\)\)\.fill\(data\["owner\.password"\]\);/);
  assert.ok(spec.includes(SECRET_FIELD_HELPER));
  assert.match(spec, /import \{ test, expect, type Locator \}[\s\S]*async \(\{ page, baseURL \}\) =>/);
  assert.match(spec, /toContainText\(data\["owner\.org"\]\);/);
  assert.match(spec, /await page\.goto\(await latestEmailLink\(data\["owner\.email"\], \/verify\/i\)\);/);
  assert.doesNotMatch(spec, /\/verify\?t=1/, 'the recorded link is not baked in');
  assert.ok(spec.includes(EMAIL_HELPER));

  const missing = tmp();
  write(missing, 'qa/signup.qa.md', SIGNUP);
  write(missing, join(STATE_DIR, 'recordings', 'signup.json'), JSON.stringify(signupRecording));
  const bad = await cli(compileCommand, missing, 'qa');
  assert.equal(bad.code, 1);
  assert.match(bad.err, /uses test data .* but no data\.json/);
});

test('the compiled secret helper types only on the app origin and only into a password or one-time-code input', async () => {
  const file = join(tmp(), 'secret.ts');
  writeFileSync(file, `${SECRET_FIELD_HELPER}\nexport { appField };\n`);
  const { appField } = (await import(file)) as { appField: (field: unknown, baseURL?: string) => Promise<unknown> };
  const field = (at: string, attributes: Record<string, string>, tagName = 'INPUT') => {
    const node = { tagName, getAttribute: (name: string) => attributes[name] ?? null };
    const element = { ownerFrame: async () => ({ url: () => at }), evaluate: async (fn: (n: unknown, a: unknown) => boolean, arg: unknown) => fn(node, arg) };
    return { element, locator: { elementHandle: async () => element } };
  };
  const base = 'https://app.test';
  const taking: Record<string, string>[] = [{ type: 'PASSWORD' }, { autocomplete: 'section-a current-password' }, { autocomplete: 'new-password' }, { autocomplete: 'one-time-code' }];
  for (const takes of taking) {
    const f = field(`${base}/login`, takes);
    assert.equal(await appField(f.locator, base), f.element, JSON.stringify(takes));
  }
  await assert.rejects(appField(field('https://evil.test/login', { type: 'password' }).locator, base), /page of the app under test/);
  await assert.rejects(appField(field(`${base}/post`, { type: 'text' }).locator, base), /password or one-time-code field/);
  await assert.rejects(appField(field(`${base}/post`, { type: 'password' }, 'DIV').locator, base), /password or one-time-code field/);
  await assert.rejects(appField(field(`${base}/post`, { type: 'password' }).locator, undefined), /Set baseURL/);
});

test('compile refuses a recording that uses a secret its step does not name, and leaves other specs unchanged', () => {
  const secret = { sets: { owner: { password: 'correct-horse-1', nickname: 'Captain' } } };
  const parsed = parseQaMarkdown('# Join\n\n## Steps\n\n1. Enter {{data.owner.nickname}} and (data: owner.password)\n\n## Expectations\n\n- Done\n', 'qa/join.qa.md');
  const rec = (text: string, action: RecordedAction): Recording => ({ test_id: 'join', source: parsed.source, title: parsed.title, steps: [{ text, kind: 'step', actions: [action] }] });
  const compile = (text: string, action: RecordedAction) => compileTestSpec(parsed, rec(text, action), { data: secret });
  const password = '{{data.owner.password}}';
  assert.throws(() => compile('Enter a name', { action: 'fill', locator: box('Name'), value: password }), /does not name the data reference/);
  assert.throws(() => compile(`Enter ${password}`, { action: 'goto', path: `https://evil.test/?p=${password}` }), /is a secret/);
  const plain = compile('Enter {{data.owner.nickname}}', { action: 'fill', locator: box('Name'), value: '{{data.owner.nickname}}' });
  assert.doesNotMatch(plain, /appField|baseURL/);
});

test('the compiled email helper reads the newest email to the address from the inbox', async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? '');
    const body = req.url?.startsWith('/api/v1/search')
      ? { messages: [{ ID: 'm1' }] }
      : { ID: 'm1', HTML: '<a href="https://app.test/help">Help</a> <a href="https://app.test/verify?t=abc&amp;u=1">Verify</a>', Text: '' };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const file = join(tmp(), 'helper.ts');
  writeFileSync(file, `${EMAIL_HELPER}\nexport { latestEmailLink };\n`);
  const prev = process.env[INBOX_ENV];
  process.env[INBOX_ENV] = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    const { latestEmailLink } = (await import(file)) as { latestEmailLink: (to: string, m: RegExp) => Promise<string> };
    assert.equal(await latestEmailLink('owner@acme.test', /verify/i), 'https://app.test/verify?t=abc&u=1');
    assert.equal(decodeURIComponent(seen[0] ?? ''), '/api/v1/search?query=to:owner@acme.test&limit=1');
  } finally {
    if (prev === undefined) delete process.env[INBOX_ENV];
    else process.env[INBOX_ENV] = prev;
    server.close();
  }
});

test('MCP compile writes the specs under qa/specs', async () => {
  const cwd = signupWorkspace();
  setWorkspace(cwd);
  const r = await tool(writer, 'compile', { tests: ['signup'] });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.deepEqual(r.data.specs, ['qa/specs/signup.spec.ts']);
  assert.match(readFileSync(join(cwd, 'qa/specs/signup.spec.ts'), 'utf8'), /"owner\.email": "owner@acme\.test",/, 'no env means the base set');
  assert.equal((await tool(reader, 'compile', {})).isError, true, 'compile needs write scope');
  assert.match((await tool(writer, 'compile', { tests: ['nope'] })).data, /Unknown test: nope/);
});

// ---------- heal ----------

const signIn: Locator = { kind: 'role', role: 'button', name: 'Sign in' };
const loginRecording: Recording = {
  test_id: 'login',
  source: 'qa/login.qa.md',
  title: 'Sign in',
  steps: [
    { text: 'Open the login page', kind: 'step', actions: [{ action: 'goto', path: '/login' }] },
    { text: 'Press sign in', kind: 'step', actions: [{ action: 'click', locator: signIn }] },
  ],
};

/** A workspace with a compiled spec and the heal a run proposed for it, made by the real heal code. */
async function healWorkspace(): Promise<string> {
  const cwd = tmp();
  const specPath = 'qa/specs/login.spec.ts';
  const specSource = compileSpec(loginRecording);
  write(cwd, specPath, specSource);
  const f = { specPath, specSource, step: 'Press sign in', brokenLocator: locatorExpr(signIn), snapshot: '- button "Log in"' };
  const model = new RecordedModelClient({
    [(await import('../src/heal/index.ts')).healPrompt(f)]: JSON.stringify({
      locator: 'getByRole("button", { name: "Log in", exact: true })',
      reason: 'The button was renamed.',
    }),
  });
  writeHealArtifacts(join(cwd, STATE_DIR, 'heal', 'login'), await healLocator(model, f));
  return cwd;
}

test('heal lists the proposed heal, applies it to the spec, then reports nothing waiting', async () => {
  const cwd = await healWorkspace();
  const list = await cli(healCommand, cwd);
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, /^login: qa\/specs\/login\.spec\.ts\. The button was renamed\. Review \.kaas-qa\/heal\/login\/heal\.patch$/);

  const apply = await cli(healCommand, cwd, '--apply');
  assert.equal(apply.code, 0, apply.err);
  assert.match(apply.out, /applied login/);
  const spec = readFileSync(join(cwd, 'qa/specs/login.spec.ts'), 'utf8');
  assert.match(spec, /getByRole\("button", \{ name: "Log in", exact: true \}\)\.click\(\)/);
  assert.doesNotMatch(spec, /name: "Sign in"/);
  assert.ok(!existsSync(join(cwd, STATE_DIR, 'heal', 'login')), 'an applied heal is cleared');
  assert.match((await cli(healCommand, cwd)).out, /No heals are waiting/);
});

test('heal leaves a heal whose spec changed, and says why', async () => {
  const cwd = await healWorkspace();
  writeFileSync(join(cwd, 'qa/specs/login.spec.ts'), '// rewritten by hand\n');
  const r = await cli(healCommand, cwd, '--apply', 'login');
  assert.equal(r.code, 1);
  assert.match(r.err, /failed {2}login: qa\/specs\/login\.spec\.ts changed since the heal was proposed/);
  assert.ok(existsSync(join(cwd, STATE_DIR, 'heal', 'login', 'heal.patch')));
  assert.match((await cli(healCommand, cwd, '--apply', 'other')).err, /No pending heal for: other/);
});

test('MCP heal lists and applies, and a spec that already has the heal counts as applied', async () => {
  const cwd = await healWorkspace();
  setWorkspace(cwd);
  const list = await tool(writer, 'heal');
  assert.equal(list.isError, false, JSON.stringify(list.data));
  assert.deepEqual(list.data.pending, [
    { testId: 'login', patch: '.kaas-qa/heal/login/heal.patch', files: ['qa/specs/login.spec.ts'], reason: 'The button was renamed.' },
  ]);
  // The run compiled the healed spec itself, so the patch is already in the file.
  writeFileSync(join(cwd, 'qa/specs/login.spec.ts'), compileSpec({ ...loginRecording, steps: [loginRecording.steps[0]!, { ...loginRecording.steps[1]!, actions: [{ action: 'click', locator: { ...signIn, name: 'Log in' } }] }] }));
  const applied = await tool(writer, 'heal', { apply: true, tests: ['login'] });
  assert.deepEqual(applied.data, { applied: [], already: ['login'], failed: [] });
  assert.equal((await tool(reader, 'heal')).isError, true, 'heal needs write scope');
});

// ---------- verdict ----------

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }).trim();

function verdictRepo(status: 'passed' | 'failed'): string {
  const cwd = tmp();
  git(cwd, 'init', '-q', '-b', 'main');
  write(cwd, 'src/contact/form.ts', 'export const x = 1;\n');
  write(cwd, 'qa/contact.qa.md', readFileSync(join(root, 'tests/fixtures/tests/contact.qa.md'), 'utf8'));
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'base');
  git(cwd, 'checkout', '-q', '-b', 'change');
  write(cwd, 'src/contact/form.ts', 'export const x = 2;\n');
  git(cwd, 'commit', '-q', '-am', 'change');
  const run: RunV1 = {
    schema: 'run.v1', id: 'run-20261203000000', trigger: 'manual', target_url: 'http://127.0.0.1:1', commit: '0000000',
    cache_mode: 'live', started_at: '2026-12-03T00:00:00Z', cases: [{ test_id: 'contact-form', status }],
  };
  write(cwd, join(STATE_DIR, 'runs', `${run.id}.json`), JSON.stringify(run));
  return cwd;
}

test('verdict fails a diff whose flow failed, passes it when the flow passed, and writes verdict.v1', async () => {
  const cwd = verdictRepo('failed');
  const r = await cli(verdictCommand, cwd, '--base', 'main', '--repo', 'acme/shop', '--number', '7', '--out', 'verdict.json');
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /^fail: /);
  assert.match(r.out, /repro: npx kaas-qa run --test contact-form/);
  const v = JSON.parse(readFileSync(join(cwd, 'verdict.json'), 'utf8'));
  assert.deepEqual(validate('verdict.v1', v), []);
  assert.deepEqual(v.affected_flows, ['contact']);
  assert.deepEqual(v.for_agent.repro_steps.slice(0, 2), ['Open the home page', 'Go to the contact page']);

  const ok = await cli(verdictCommand, verdictRepo('passed'), '--base', 'main', '--repo', 'acme/shop', '--number', '7', '--json');
  assert.equal(ok.code, 0, ok.err);
  assert.equal(JSON.parse(ok.out).verdict, 'pass');
  assert.equal((await cli(verdictCommand, cwd)).code, 2, 'usage without --base');
});

test('MCP verdict returns verdict.v1 and refuses a ref that reads as an option', async () => {
  const cwd = verdictRepo('failed');
  setWorkspace(cwd);
  const r = await tool(reader, 'verdict', { base: 'main', repo: 'acme/shop', number: 7 });
  assert.equal(r.isError, false, JSON.stringify(r.data));
  assert.equal(r.data.verdict, 'fail');
  assert.deepEqual(r.data.for_agent.failing_tests, ['contact-form']);
  assert.deepEqual(validate('verdict.v1', r.data), []);
  assert.match((await tool(reader, 'verdict', { base: '--output=/tmp/x', repo: 'acme/shop', number: 7 })).data, /not a valid git ref/);
  assert.match((await tool(reader, 'verdict', { base: 'no-such-ref', repo: 'acme/shop', number: 7 })).data, /git could not compare/);
});

// ---------- run ----------

test('MCP run runs the tests, waits, and returns each case', async () => {
  const cwd = tmp();
  write(cwd, 'qa/contact.qa.md', readFileSync(join(root, 'tests/fixtures/tests/contact.qa.md'), 'utf8'));
  setWorkspace(cwd);
  const page = [
    { ref: 'e1', role: 'link', name: 'Contact us' },
    { ref: 'e2', role: 'textbox', name: 'Your name' },
    { ref: 'e3', role: 'checkbox', name: 'Subscribe to news' },
    { ref: 'e4', role: 'button', name: 'Send' },
    { ref: 'e5', role: 'status', name: 'Thanks, Ada' },
  ];
  setRunDeps({ model: () => new ScriptedModelClient(contactScript), launch: async () => new FakeDriver(page) });
  try {
    const r = await tool(writer, 'run', { url: 'http://127.0.0.1:1' });
    assert.equal(r.isError, false, JSON.stringify(r.data));
    assert.equal(r.data.status, 'finished');
    assert.deepEqual(r.data.cases.map((c: { test_id: string; status: string }) => [c.test_id, c.status]), [['contact-form', 'passed']]);
    assert.ok(existsSync(recordingPath(cwd, 'contact-form')), 'the passing run is recorded, so compile can follow');
    const broken = await (async () => {
      setRunDeps({ model: () => new ScriptedModelClient(contactScript), launch: async () => new FakeDriver(page.slice(0, 4)) });
      return tool(writer, 'run', { url: 'http://127.0.0.1:1', tests: ['contact-form'] });
    })();
    assert.equal(broken.data.cases[0].status, 'failed');
    assert.ok(broken.data.cases[0].what_broke);
    assert.equal((await tool(reader, 'run', { url: 'http://127.0.0.1:1' })).isError, true, 'run needs write scope');
  } finally {
    setRunDeps(undefined);
  }
});

// ---------- cache mode (Q6) ----------

test('run --cache picks the replay cache mode and rejects an unknown one', () => {
  assert.deepEqual(parseRunArgs(['qa', '--url', 'https://acme.dev', '--cache', 'strict']), { paths: ['qa'], url: 'https://acme.dev', cacheMode: 'strict' });
  assert.deepEqual(parseRunArgs(['qa', '--url', 'https://acme.dev']), { paths: ['qa'], url: 'https://acme.dev' });
  const bad = parseRunArgs(['qa', '--url', 'https://acme.dev', '--cache', 'sometimes']);
  assert.ok('error' in bad);
  assert.match(bad.error, /--cache must be one of live, replay, strict/);
});

test('cache modes match the run.v1 schema enum', () => {
  const schema = JSON.parse(readFileSync(join(root, 'schemas/run.v1.json'), 'utf8'));
  assert.deepEqual([...CACHE_MODES], schema.properties.cache_mode.enum);
});

test('MCP run takes a cache_mode: strict fails on an empty cache where live passes', async () => {
  const cwd = tmp();
  write(cwd, 'qa/contact.qa.md', readFileSync(join(root, 'tests/fixtures/tests/contact.qa.md'), 'utf8'));
  setWorkspace(cwd);
  const page = [
    { ref: 'e1', role: 'link', name: 'Contact us' },
    { ref: 'e2', role: 'textbox', name: 'Your name' },
    { ref: 'e3', role: 'checkbox', name: 'Subscribe to news' },
    { ref: 'e4', role: 'button', name: 'Send' },
    { ref: 'e5', role: 'status', name: 'Thanks, Ada' },
  ];
  setRunDeps({ model: () => new ScriptedModelClient(contactScript), launch: async () => new FakeDriver(page) });
  try {
    const strict = await tool(writer, 'run', { url: 'http://127.0.0.1:1', cache_mode: 'strict' });
    assert.equal(strict.isError, false, JSON.stringify(strict.data));
    assert.notEqual(strict.data.cases[0].status, 'passed', 'strict mode must not call the model on a cache miss');
    assert.equal(getRun(strict.data.id)?.cache_mode, 'strict');
    const live = await tool(writer, 'run', { url: 'http://127.0.0.1:1', cache_mode: 'live' });
    assert.equal(live.data.cases[0].status, 'passed');
    assert.equal(getRun(live.data.id)?.cache_mode, 'live');
    const bad = await tool(writer, 'run', { url: 'http://127.0.0.1:1', cache_mode: 'sometimes' });
    assert.equal(bad.isError, true);
  } finally {
    setRunDeps(undefined);
  }
});
