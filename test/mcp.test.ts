// MCP server: scopes, no delete tools, the agent loop (fail, issue, fix, rerun, pass), OAuth and client config.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { configure } from '../src/mcp/configure.ts';
import { setRunDeps, waitForRun } from '../src/mcp/jobs.ts';
import { handleMessage, type Session } from '../src/mcp/protocol.ts';
import { loadTools } from '../src/mcp/registry.ts';
import { scopesFor, serveHttp, serveStdio } from '../src/mcp/server.ts';
import { getRun, readEvidence, setWorkspace } from '../src/mcp/workspace.ts';
import type { SnapshotElement } from '../src/runner/types.ts';
import { FakeDriver } from '../tests/fixtures/fake-driver.ts';
import { ScriptedModelClient, contactScript } from '../tests/fixtures/scripted-model.ts';

const root = new URL('..', import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-mcp-'));
const full: SnapshotElement[] = [
  { ref: 'e1', role: 'link', name: 'Contact us' },
  { ref: 'e2', role: 'textbox', name: 'Your name' },
  { ref: 'e3', role: 'checkbox', name: 'Subscribe to news' },
  { ref: 'e4', role: 'button', name: 'Send' },
  { ref: 'e5', role: 'status', name: 'Thanks, Ada' },
];
const broken = full.slice(0, 4); // the app shows no thank you message

const writer: Session = { scopes: scopesFor('write') };
const reader: Session = { scopes: scopesFor('read') };
let n = 0;
async function call(session: Session, name: string, args: Record<string, unknown> = {}) {
  const r = (await handleMessage({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }, session)) as {
    result?: { content: { text: string }[]; isError: boolean };
    error?: { message: string };
  };
  if (!r.result) return { isError: true, data: r.error?.message };
  const text = r.result.content[0]!.text;
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { isError: r.result.isError, data: data as any };
}

function workspaceWithTest(): string {
  const dir = tmp();
  mkdirSync(join(dir, 'qa'));
  cpSync(join(root, 'tests/fixtures/tests/contact.qa.md'), join(dir, 'qa/contact.qa.md'));
  setWorkspace(dir);
  return dir;
}

test('there are no delete tools, and every new tool declares a scope', async () => {
  const tools = await loadTools();
  assert.deepEqual(tools.filter((t) => /delete|remove|destroy|drop/i.test(`${t.name} ${t.description.split('.')[0]}`)), []);
  const mine = tools.filter((t) => /^(runs|cases|issues|evidence|knowledge|rules|plans|labels)-/.test(t.name));
  assert.ok(mine.length >= 20);
  for (const t of mine) assert.ok(t.scope === 'read' || t.scope === 'write', `${t.name}: no scope`);
  for (const resource of ['runs', 'cases', 'issues', 'evidence', 'knowledge', 'rules', 'plans', 'labels']) {
    assert.ok(mine.some((t) => t.name.startsWith(`${resource}-`)), `no ${resource} tool`);
  }
  for (const a of ['list', 'get', 'start', 'rerun', 'cancel']) assert.ok(tools.some((t) => t.name === `runs-${a}`), `runs-${a}`);
});

test('a read connection lists only read tools and cannot call a write tool', async () => {
  workspaceWithTest();
  const list = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, reader)) as { result: { tools: { name: string }[] } };
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes('runs-get'));
  assert.ok(!names.includes('runs-start'));
  const denied = await call(reader, 'runs-start', { url: 'http://x.test' });
  assert.equal(denied.isError, true);
  assert.match(String(denied.data), /no write access/);
  const unlabelled = await call(reader, 'explore', { url: 'http://x.test' });
  assert.equal(unlabelled.isError, true, 'a tool with no scope needs write');
});

test('the loop: a run fails, the issue says what broke, the fix is rerun and passes', async () => {
  const dir = workspaceWithTest();
  let page = full;
  setRunDeps({ model: () => new ScriptedModelClient(contactScript), launch: async () => new FakeDriver(page) });

  page = broken;
  const first = await call(writer, 'runs-start', { url: 'http://app.test', tests: ['contact-form'] });
  assert.equal(first.data.status, 'running');
  await waitForRun(first.data.id);
  const got = await call(reader, 'runs-get', { run_id: first.data.id });
  assert.equal(got.data.status, 'finished');
  assert.equal(got.data.failed, 1);
  assert.match(got.data.cases[0].what_broke, /thank you message|Thanks/i);
  // The record keeps where the evidence was written, under this run's own id, and no second record appears.
  const stored = getRun(first.data.id)?.cases[0];
  assert.ok(stored?.evidence_ref?.includes(first.data.id), `evidence_ref was ${stored?.evidence_ref}`);
  assert.equal(readEvidence(first.data.id, 'contact-form')?.run_id, first.data.id);
  assert.equal((await call(reader, 'evidence-get', { run_id: first.data.id, test_id: 'contact-form' })).data.available, true);
  assert.deepEqual(readdirSync(join(dir, '.kaas-qa', 'runs')).sort(), [`${first.data.id}.json`, `${first.data.id}.messages.json`]);
  const open = (await call(reader, 'issues-list', { status: 'open' })).data.issues;
  assert.equal(open.length, 1);
  assert.equal(open[0].test_id, 'contact-form');
  assert.doesNotMatch(JSON.stringify(got.data), /\bat .*\.ts:\d+|Error:|anthropic|claude/i);

  page = full; // the agent fixed the app
  const again = await call(writer, 'runs-rerun', { run_id: first.data.id });
  await waitForRun(again.data.id);
  assert.equal((await call(reader, 'runs-get', { run_id: again.data.id })).data.passed, 1);
  assert.equal((await call(reader, 'issues-list', { status: 'open' })).data.issues.length, 0);
  assert.equal((await call(reader, 'issues-list', { status: 'fixed' })).data.issues.length, 1);

  const listed = (await call(reader, 'runs-list')).data.runs.map((r: { id: string }) => r.id);
  assert.ok(listed.includes(first.data.id) && listed.includes(again.data.id));
  assert.equal((await call(writer, 'runs-rerun', { run_id: again.data.id })).isError, true, 'nothing failed to rerun');
  setRunDeps(undefined);
});

test('cancel skips the cases that have not started', async () => {
  const dir = workspaceWithTest();
  writeFileSync(join(dir, 'qa/second.qa.md'), readFileSync(join(dir, 'qa/contact.qa.md'), 'utf8').replace('id: contact-form', 'id: second'));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  setRunDeps({
    model: () => new ScriptedModelClient(contactScript),
    launch: async () => {
      await gate;
      return new FakeDriver(full);
    },
  });
  const r = await call(writer, 'runs-start', { url: 'http://app.test' });
  assert.equal((await call(writer, 'runs-cancel', { run_id: r.data.id })).isError, false);
  release();
  await waitForRun(r.data.id);
  const got = (await call(reader, 'runs-get', { run_id: r.data.id })).data;
  assert.equal(got.status, 'cancelled');
  assert.deepEqual(got.cases.map((c: { status: string }) => c.status), ['passed', 'skipped']);
  assert.equal((await call(writer, 'runs-cancel', { run_id: r.data.id })).isError, true, 'already finished');
  setRunDeps(undefined);
});

test('rules, plans, labels and issues are append or update only and survive a reload', async () => {
  workspaceWithTest();
  await call(writer, 'rules-set', { text: 'Dismiss the cookie banner first.' });
  await call(writer, 'rules-set', { rule_id: 'rule-1', text: 'Dismiss the cookie banner first, then continue.' });
  assert.equal((await call(reader, 'rules-list')).data.rules.length, 1);
  const plan = await call(writer, 'plans-set', { name: 'smoke', tests: ['contact-form'] });
  assert.equal((await call(reader, 'plans-get', { plan_id: plan.data.id })).data.name, 'smoke');
  await call(writer, 'labels-add', { test_id: 'contact-form', label: 'smoke' });
  await call(writer, 'labels-add', { test_id: 'contact-form', label: 'smoke' });
  assert.deepEqual((await call(reader, 'labels-list')).data.labels[0].labels, ['smoke']);
  assert.deepEqual((await call(reader, 'cases-list', { label: 'smoke' })).data.cases.map((c: { id: string }) => c.id), ['contact-form']);
  const issue = await call(writer, 'issues-create', { title: 'Footer link is dead', summary: 'The footer link 404s.' });
  await call(writer, 'issues-update', { issue_id: issue.data.id, comment: 'Seen on mobile too.', status: 'wont-fix' });
  assert.equal((await call(reader, 'issues-get', { issue_id: issue.data.id })).data.comments.length, 1);
});

test('a path or id from the caller cannot leave the workspace', async () => {
  workspaceWithTest();
  const r = await call(reader, 'evidence-get', { run_id: '../../etc', test_id: 'x' });
  assert.equal(r.isError, true);
  assert.doesNotMatch(String(r.data), /\/etc|\.ts:\d+/);
});

test('errors show no stack trace or path to the client', async () => {
  const dir = tmp();
  setWorkspace(dir);
  mkdirSync(join(dir, '.kaas-qa', 'labels.json'), { recursive: true }); // a write that cannot succeed
  const logged: string[] = [];
  const r = await call({ ...writer, log: (l) => logged.push(l) }, 'labels-add', { test_id: 'a', label: 'b' });
  assert.equal(r.isError, true);
  assert.doesNotMatch(String(r.data), /\.ts|\bat |EISDIR|\/tmp/);
  assert.match(logged.join(), /EISDIR/, 'the operator log keeps the detail');
});

test('stdio answers initialize, tools/list and a bad line', async () => {
  const input = new PassThrough();
  const chunks: string[] = [];
  const done = serveStdio({ scope: 'read', input, output: { write: (s) => chunks.push(s) } });
  input.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
  input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  input.write('nonsense\n');
  input.end('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
  await done;
  const out = chunks.join('').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(out.length, 3);
  assert.equal(out.find((m) => m.id === 1).result.serverInfo.name, 'kaas-qa');
  assert.equal(out.find((m) => m.id === null).error.code, -32700);
  assert.ok(out.find((m) => m.id === 2).result.tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint));
});

const b64 = (s: string) => createHash('sha256').update(s).digest('base64url');

test('HTTP: no token is 401, then dynamic registration, PKCE, scopes and refresh work', async () => {
  workspaceWithTest();
  const { server, oauth, url } = await serveHttp({ port: 0, approvalCode: 'let-me-in', log: () => {} });
  try {
    const rpc = (token: string | undefined, body: unknown) =>
      fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const none = await rpc(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(none.status, 401);
    assert.match(none.headers.get('www-authenticate') ?? '', /oauth-protected-resource/);
    const meta = await (await fetch(`${url}/.well-known/oauth-authorization-server`)).json();
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);

    const bad = await fetch(`${url}/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: ['http://evil.test/cb'] }) });
    assert.equal(bad.status, 400);
    const reg = await (await fetch(`${url}/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/cb'], client_name: 'Test' }) })).json();

    async function authorize(scope: string, code: string) {
      const verifier = 'v'.repeat(50);
      const params = { client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', response_type: 'code', state: 's1', code_challenge: b64(verifier), code_challenge_method: 'S256', scope };
      const page = await fetch(`${url}/authorize?${new URLSearchParams(params)}`);
      assert.equal(page.status, 200);
      const post = await fetch(`${url}/authorize`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ ...params, decision: 'approve', approval_code: code }) });
      return { post, verifier };
    }
    const wrong = await authorize('qa:read', 'guess');
    assert.equal(wrong.post.status, 403);
    const ok = await authorize('qa:read', oauth.approvalCode);
    const redirect = new URL(ok.post.headers.get('location')!);
    assert.equal(redirect.searchParams.get('state'), 's1');
    const code = redirect.searchParams.get('code')!;
    const form = (o: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(o) });
    const badVerifier = await fetch(`${url}/token`, form({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: 'wrong' }));
    assert.equal(badVerifier.status, 400);
    const retry = await fetch(`${url}/token`, form({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: ok.verifier }));
    assert.equal(retry.status, 400, 'a code is single use, even after a failed try');

    const second = await authorize('qa:read', oauth.approvalCode);
    const code2 = new URL(second.post.headers.get('location')!).searchParams.get('code')!;
    const tok = await (await fetch(`${url}/token`, form({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: second.verifier }))).json();
    assert.equal(tok.scope, 'qa:read');
    const list = await (await rpc(tok.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    assert.ok(!list.result.tools.some((t: { name: string }) => t.name === 'runs-start'));
    const w = await (await rpc(tok.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'runs-start', arguments: { url: 'http://x.test' } } })).json();
    assert.equal(w.result.isError, true);

    const next = await (await fetch(`${url}/token`, form({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: reg.client_id }))).json();
    assert.ok(next.access_token && next.access_token !== tok.access_token);
    const reused = await fetch(`${url}/token`, form({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: reg.client_id }));
    assert.equal(reused.status, 400, 'refresh tokens rotate');

    const full = await authorize('qa:read qa:write', oauth.approvalCode);
    const c3 = new URL(full.post.headers.get('location')!).searchParams.get('code')!;
    const t3 = await (await fetch(`${url}/token`, form({ grant_type: 'authorization_code', code: c3, client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: full.verifier }))).json();
    const l3 = await (await rpc(t3.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    assert.ok(l3.result.tools.some((t: { name: string }) => t.name === 'runs-start'));
  } finally {
    server.close();
  }
});

test('mcp configure writes each client config and keeps other servers', () => {
  const cwd = tmp();
  const home = tmp();
  writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  assert.equal(configure({ client: 'claude-code', cwd }), join(cwd, '.mcp.json'));
  const j = JSON.parse(readFileSync(join(cwd, '.mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(j.mcpServers).sort(), ['kaas-qa', 'other']);
  assert.deepEqual(j.mcpServers['kaas-qa'], { command: 'npx', args: ['kaas-qa', 'mcp'] });

  configure({ client: 'cursor', cwd, scope: 'read' });
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, '.cursor/mcp.json'), 'utf8')).mcpServers['kaas-qa'].args, ['kaas-qa', 'mcp', '--scope', 'read']);

  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.codex/config.toml'), 'model = "x"\n\n[mcp_servers.other]\ncommand = "y"\n');
  configure({ client: 'codex', cwd, home });
  configure({ client: 'codex', cwd, home, http: 'https://qa.example.com/mcp' });
  const toml = readFileSync(join(home, '.codex/config.toml'), 'utf8');
  assert.match(toml, /\[mcp_servers\.other\]\ncommand = "y"/);
  assert.equal(toml.match(/\[mcp_servers\.kaas-qa\]/g)?.length, 1, 'rerun replaces, not appends');
  assert.match(toml, /url = "https:\/\/qa\.example\.com\/mcp"/);

  assert.throws(() => configure({ client: 'cursor', cwd, http: 'http://evil.test/mcp' }), /https/);
  writeFileSync(join(cwd, '.mcp.json'), '{nope');
  assert.throws(() => configure({ client: 'claude-code', cwd }), /not valid JSON/);
});

test('kaas-qa mcp configure and bad arguments', async () => {
  const { default: mcp } = await import('../src/cli/commands/mcp.ts');
  const cwd = tmp();
  const out: string[] = [];
  const err: string[] = [];
  const ctx = (argv: string[]) => ({ argv, cwd, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
  assert.equal(await mcp.run(ctx(['configure', '--client', 'claude-code'])), 0);
  assert.match(out.join(), /\.mcp\.json/);
  assert.equal(await mcp.run(ctx(['configure', '--client', 'vim'])), 2);
  assert.equal(await mcp.run(ctx(['--scope', 'admin'])), 2);
  assert.equal(await mcp.run(ctx(['nope'])), 2);
});

test('the skills name only tools that exist, and the demo transcript does too', async () => {
  const names = new Set((await loadTools()).map((t) => t.name));
  for (const f of ['skills/claude-code/kaas-qa-loop/SKILL.md', 'skills/codex/kaas-qa-loop/SKILL.md', 'docs/demo/loop.md']) {
    const text = readFileSync(join(root, f), 'utf8');
    if (f.endsWith('SKILL.md')) assert.match(text, /^---\nname: kaas-qa-loop\ndescription: .+\n---\n/, `${f}: frontmatter`);
    const used = new Set([...text.matchAll(/\b((?:runs|cases|issues|evidence|knowledge|rules|plans|labels)-[a-z]+)\b/g)].map((m) => m[1]!));
    assert.ok(used.size > 0, `${f}: names no tools`);
    for (const u of used) assert.ok(names.has(u), `${f}: ${u} is not a tool`);
  }
  for (const t of ['runs-start', 'runs-get', 'evidence-get', 'runs-rerun']) {
    assert.match(readFileSync(join(root, 'skills/claude-code/kaas-qa-loop/SKILL.md'), 'utf8'), new RegExp(t));
  }
});

// Every tool works in the MCP workspace, not the server process folder, and a caller-fixable problem says what to fix.
test('explore writes into the workspace, so knowledge-get sees it; an unreachable app is a fixable error', async () => {
  const dir = workspaceWithTest();
  const { createServer } = await import('node:http');
  const app = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html><head><title>Home</title></head><body>hi</body></html>'));
  await new Promise<void>((ok) => app.listen(0, '127.0.0.1', ok));
  const port = (app.address() as { port: number }).port;
  try {
    const r = await call(writer, 'explore', { url: `http://127.0.0.1:${port}/`, budget: 1 });
    assert.equal(r.isError, false, String(r.data));
    assert.ok(readdirSync(join(dir, '.kaas-qa', 'knowledge')).includes('knowledge.json'));
    const k = await call(reader, 'knowledge-get');
    assert.equal(k.isError, false);
    assert.notEqual(k.data.available, false, 'knowledge-get reads what explore just wrote');
  } finally {
    app.close();
  }
  const down = await call(writer, 'explore', { url: `http://127.0.0.1:${port}/` });
  assert.equal(down.isError, true);
  assert.match(String(down.data), /Could not reach/);
  const bad = await call(writer, 'explore', { url: 'file:///etc/passwd' });
  assert.equal(bad.isError, true);
  assert.match(String(bad.data), /http or https/);
});

test('coverage reads the workspace config and ignores a caller-supplied folder', async () => {
  const dir = workspaceWithTest();
  writeFileSync(join(dir, 'kaas-qa.config.json'), JSON.stringify({ coverage: { matrix: { personas: ['guest'], locales: ['de-DE'] } } }));
  const r = await call(writer, 'coverage', { args: ['matrix'], cwd: root });
  assert.equal(r.isError, false, String(r.data));
  assert.equal(r.data.code, 0);
  assert.ok(r.data.lines.length > 0 && r.data.lines.every((l: string) => l.includes('de-DE')), r.data.lines.join(','));
});

test('pr outside a git checkout says it is not a git repository, like verdict', async () => {
  workspaceWithTest();
  const r = await call(writer, 'pr', { base: 'main', url: 'https://preview.example', repo: 'o/r', number: 1 });
  assert.equal(r.isError, true);
  assert.match(String(r.data), /This folder is not a git repository/);
});

test('file-bug names the missing bug field instead of failing opaquely, with or without dryRun', async () => {
  for (const dryRun of [true, false]) {
    const r = await call(writer, 'file-bug', { tracker: 'jira', project: 'PAY', tokenFile: '/nonexistent', bug: { title: 'Checkout breaks' }, dryRun });
    assert.equal(r.isError, true);
    assert.match(String(r.data), /bug needs a flow and a title/);
  }
  const r = await call(writer, 'file-bug', { tracker: 'jira', tokenFile: '/nonexistent', bug: { title: 't', flow: 'f' }, dryRun: true });
  assert.match(String(r.data), /jira needs a project/);
});
