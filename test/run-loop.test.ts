// The run loop wires heal, flaky, evidence and masking. A fake browser with locators, captures and masked fields.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { FakeInbox } from '../src/auth-data/index.ts';
import { validate } from '../src/contracts/index.ts';
import { caseSpec } from '../src/dashboard/pages/case-data.ts';
import type { PageSink } from '../src/evidence/index.ts';
import type { RedactRules } from '../src/redact/index.ts';
import { parseQaMarkdown } from '../src/runner/markdown.ts';
import { PlaywrightDriver } from '../src/runner/playwright-driver.ts';
import { runTest } from '../src/runner/agent.ts';
import { evidenceDir, ledgerPath, recordingPath, runTests, STATE_DIR } from '../src/runner/run.ts';
import { locatorExpr, parseLocatorCode } from '../src/runner/spec.ts';
import {
  LocatorError,
  type Action,
  type Capture,
  type Driver,
  type Locator,
  type PageAction,
  type Snapshot,
} from '../src/runner/types.ts';
import { healPrompt } from '../src/heal/index.ts';
import { replayRecording, snapshotText } from '../src/runner/replay.ts';
import { ScriptedModelClient } from '../tests/fixtures/scripted-model.ts';
import { RecordedModelClient } from './fakes/recorded-model.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-qa-loop-'));
const SECRET = 'hunter2-sesame';

interface El {
  ref: string;
  role: string;
  name: string;
  value?: string;
  /** Matches a mask selector, like input[type=password]. */
  masked?: boolean;
}

/** A page whose elements are found by role and name, like Playwright's getByRole. */
class LocatorDriver implements Driver {
  readonly replayed: PageAction[] = [];
  private readonly els: El[];
  private readonly failOnce: Set<string>;

  constructor(els: El[], failOnce: string[] = []) {
    this.els = els.map((e) => ({ ...e }));
    this.failOnce = new Set(failOnce);
  }

  async snapshot(): Promise<Snapshot> {
    return {
      url: 'http://fake.test/login',
      title: 'Login',
      elements: this.els.map(({ ref, role, name, value, masked }) => (value && !masked ? { ref, role, name, value } : { ref, role, name })),
    };
  }

  private find(l: Locator): El | undefined {
    return l.kind === 'role' ? this.els.find((e) => e.role === l.role && e.name === l.name) : undefined;
  }

  async perform(a: Exclude<Action, { action: 'done' }>): Promise<PageAction> {
    if (a.action === 'goto' || a.action === 'expect_url') return a;
    const el = this.els.find((e) => e.ref === a.ref);
    if (!el) throw new Error(`There is no element ${a.ref} on the page.`);
    const { ref: _ref, ...rest } = a;
    const recorded = { ...rest, locator: { kind: 'role', role: el.role, name: el.name } } as PageAction;
    await this.replay(recorded);
    return recorded;
  }

  async replay(a: PageAction): Promise<void> {
    if (this.failOnce.delete(a.action)) throw new Error(`The action timed out on ${a.action}.`);
    if (!('locator' in a)) return;
    const el = this.find(a.locator);
    if (!el) throw new LocatorError('The recorded locator matches nothing on the page.');
    if (a.action === 'fill') el.value = a.value;
    if (a.action === 'expect_text' && !el.name.includes(a.text)) throw new Error(`The element did not contain "${a.text}".`);
    this.replayed.push(a);
  }

  async capture(rules: RedactRules): Promise<Capture> {
    assert.ok(rules.selectors.includes('input[type=password]'));
    const masked = this.els.filter((e) => e.masked && e.value).map((e) => e.value as string);
    // Like the Playwright driver: masked elements lose their value in the DOM, but the page text is raw.
    const dom = this.els
      .map((e) => `<div role="${e.role}" data-value="${e.masked ? '[REDACTED]' : (e.value ?? '')}">${e.name}</div>`)
      .join('\n');
    return { screenshot: new Uint8Array([137, 80, 78, 71]), dom: `<html><body>${dom}<p>Welcome back, ${SECRET}</p></body></html>`, masked };
  }

  async close(): Promise<void> {}
}

const md = `---
id: login
---
# A member can sign in

## Steps

1. Enter the password
2. Press sign in

## Expectations

- A welcome message shows
`;
const t = parseQaMarkdown(md, 'qa/login.qa.md');

const signIn: Locator = { kind: 'role', role: 'button', name: 'Sign in' };
const password: Locator = { kind: 'role', role: 'textbox', name: 'Password' };
const welcome: Locator = { kind: 'role', role: 'status', name: 'Welcome back' };
const recording = {
  test_id: 'login',
  source: 'qa/login.qa.md',
  title: 'A member can sign in',
  steps: [
    { text: 'Enter the password', kind: 'step', actions: [{ action: 'goto', path: '/login' }, { action: 'fill', locator: password, value: SECRET }] },
    { text: 'Press sign in', kind: 'step', actions: [{ action: 'click', locator: signIn }] },
    { text: 'A welcome message shows', kind: 'expectation', actions: [{ action: 'expect_text', locator: welcome, text: 'Welcome' }] },
  ],
};

/** The app renamed the Sign in button to Log in. */
const drifted: El[] = [
  { ref: 'e1', role: 'textbox', name: 'Password', masked: true },
  { ref: 'e2', role: 'button', name: 'Log in' },
  { ref: 'e3', role: 'status', name: 'Welcome back' },
];

const writeJson = (p: string, v: unknown) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(v, null, 2));
};

/** A fresh repo holding a recording from an earlier passing run. */
function withRecording(): string {
  const cwd = tmp();
  writeJson(recordingPath(cwd, 'login'), recording);
  return cwd;
}

/** The one heal prompt this run should send, and the model's recorded answer. */
async function healModel(): Promise<RecordedModelClient> {
  const page = await new LocatorDriver(drifted).snapshot();
  const prompt = healPrompt({
    specPath: 'qa/specs/login.spec.ts',
    specSource: '',
    step: 'Press sign in',
    brokenLocator: locatorExpr(signIn),
    snapshot: snapshotText(page),
  });
  return new RecordedModelClient({
    [prompt]: JSON.stringify({ locator: `getByRole("button", { name: "Log in", exact: true })`, reason: 'The button was renamed.' }),
  });
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
}

test('parseLocatorCode reads back what locatorExpr writes, and model-style variants', () => {
  for (const l of [signIn, password, { kind: 'label', text: 'Your "name"' }, { kind: 'testid', id: 'go' }, { kind: 'role', role: 'main' }] as Locator[]) {
    assert.deepEqual(parseLocatorCode(locatorExpr(l)), l);
  }
  assert.deepEqual(parseLocatorCode(`page.getByRole('button', { name: 'Log in' })`), { kind: 'role', role: 'button', name: 'Log in' });
  assert.equal(parseLocatorCode('locator("#go")'), undefined);
});

test('a recorded run with a broken selector heals and passes', async () => {
  const cwd = withRecording();
  const model = await healModel();
  const driver = new LocatorDriver(drifted);
  const out = await runTests([t], { cwd, baseUrl: 'http://127.0.0.1:1', model, launch: async () => driver });
  assert.deepEqual(out.blocking, []);
  assert.equal(out.run.cases[0]?.status, 'passed', out.messages.join('\n'));
  assert.equal(model.calls.length, 1, 'only the heal prompt reaches the model');
  assert.deepEqual(
    driver.replayed.find((a) => a.action === 'click'),
    { action: 'click', locator: { kind: 'role', role: 'button', name: 'Log in' } },
  );
  const stored = JSON.parse(readFileSync(recordingPath(cwd, 'login'), 'utf8'));
  assert.equal(stored.steps[1].actions[0].locator.name, 'Log in');
  const patch = readFileSync(join(cwd, STATE_DIR, 'heal', 'login', 'heal.patch'), 'utf8');
  assert.match(patch, /^-.*getByRole\("button", \{ name: "Sign in", exact: true \}\)/m);
  assert.match(patch, /^\+.*getByRole\("button", \{ name: "Log in", exact: true \}\)/m);
  assert.match(out.messages.join('\n'), /login: healed 1 locator/);
});

test('evidence files exist for each step and a masked field never appears in them', async () => {
  const cwd = withRecording();
  const out = await runTests([t], { cwd, baseUrl: 'http://127.0.0.1:1', model: await healModel(), launch: async () => new LocatorDriver(drifted) });
  const c = out.run.cases[0];
  assert.equal(c?.evidence_ref, join(STATE_DIR, 'evidence', out.run.id, 'login', 'index.json'));
  const dir = evidenceDir(cwd, out.run.id, 'login');
  const bundle = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  assert.deepEqual(validate('evidence.v1', bundle), []);
  assert.equal(bundle.steps.length, 3);
  for (const s of bundle.steps) {
    assert.ok(existsSync(join(dir, s.screenshot_path)), `screenshot for step ${s.index}`);
    assert.ok(existsSync(join(dir, s.dom_snapshot_ref)), `DOM for step ${s.index}`);
  }
  assert.equal(bundle.trace_path, 'trace.ndjson');
  const trace = readFileSync(join(dir, 'trace.ndjson'), 'utf8');
  assert.match(trace, /"action":"fill"/);
  assert.match(trace, /\[REDACTED:field\]/);
  const all = files(dir);
  assert.ok(all.length >= 9);
  for (const f of all) assert.ok(!readFileSync(f).toString('latin1').includes(SECRET), `${f} holds the masked value`);
});

test('a failure that passes on retry is classified flaky and does not block', async () => {
  const cwd = withRecording();
  const ok: El[] = drifted.map((e) => (e.ref === 'e2' ? { ...e, name: 'Sign in' } : e));
  let launches = 0;
  const out = await runTests([t], {
    cwd,
    baseUrl: 'http://127.0.0.1:1',
    model: new RecordedModelClient({}),
    // The first page times out once on click, which is not a locator failure, so it is not healed.
    launch: async () => new LocatorDriver(ok, launches++ === 0 ? ['click'] : []),
  });
  assert.equal(out.run.cases[0]?.status, 'passed');
  assert.deepEqual(out.blocking, []);
  assert.match(out.messages.join('\n'), /login: flaky\. It failed, then passed on retry/);
  const ledger = JSON.parse(readFileSync(ledgerPath(cwd), 'utf8'));
  assert.equal(ledger.tests.login.flips, 1);
});

test('a hard failure blocks the run, unless the test is quarantined', async () => {
  const cwd = withRecording();
  const broken: El[] = drifted.filter((e) => e.ref !== 'e3');
  const opts = { cwd, baseUrl: 'http://127.0.0.1:1', launch: async () => new LocatorDriver(broken) };
  const first = await runTests([t], { ...opts, model: await healModel() });
  assert.equal(first.run.cases[0]?.status, 'failed');
  assert.deepEqual(first.blocking, ['login']);
  writeJson(ledgerPath(cwd), { flip_threshold: 3, clean_runs_to_release: 10, tests: { login: { flips: 3, quarantined: true, clean_streak: 0 } } });
  const second = await runTests([t], { ...opts, model: await healModel() });
  assert.equal(second.run.cases[0]?.status, 'failed');
  assert.deepEqual(second.blocking, []);
  assert.match(second.messages.join('\n'), /quarantined as flaky/);
});

test('strict mode makes no model calls and fails on a cache miss', async () => {
  const cwd = withRecording();
  const model = await healModel();
  const out = await runTests([t], { cwd, baseUrl: 'http://127.0.0.1:1', model, cacheMode: 'strict', launch: async () => new LocatorDriver(drifted) });
  assert.equal(model.calls.length, 0);
  assert.equal(out.run.cache_mode, 'strict');
  assert.equal(out.run.cases[0]?.status, 'failed');
  assert.match(out.messages.join('\n'), /Replay cache miss/);
});

test('a heal answered once is replayed from the cache in strict mode', async () => {
  const cwd = withRecording();
  await runTests([t], { cwd, baseUrl: 'http://127.0.0.1:1', model: await healModel(), launch: async () => new LocatorDriver(drifted) });
  // Put the stale recording back: the cached heal answers it with no model call.
  writeJson(recordingPath(cwd, 'login'), recording);
  const model = new RecordedModelClient({});
  const out = await runTests([t], { cwd, baseUrl: 'http://127.0.0.1:1', model, cacheMode: 'strict', launch: async () => new LocatorDriver(drifted) });
  assert.equal(out.run.cases[0]?.status, 'passed', out.messages.join('\n'));
  assert.equal(out.run.cases[0]?.cache_hit, true);
  assert.equal(model.calls.length, 0);
});

/** A login page that keeps every filled value and every address it was sent to. */
class RecordingDriver extends LocatorDriver {
  readonly filled: string[] = [];
  readonly visited: string[] = [];

  override async replay(a: PageAction): Promise<void> {
    if (a.action === 'fill') this.filled.push(a.value);
    if (a.action === 'goto') this.visited.push(a.path);
    await super.replay(a);
  }

  override async perform(a: Exclude<Action, { action: 'done' }>): Promise<PageAction> {
    if (a.action === 'goto') this.visited.push(a.path);
    return super.perform(a);
  }
}

const loginPage: El[] = [
  { ref: 'e1', role: 'textbox', name: 'Password', masked: true },
  { ref: 'e2', role: 'button', name: 'Sign in' },
  { ref: 'e3', role: 'status', name: 'Welcome back' },
];

/** A repo with one test file and the data.json it reads. */
function dataRepo(markdown: string) {
  const cwd = tmp();
  writeJson(join(cwd, 'qa', 'data.json'), {
    sets: { owner: { email: 'owner@acme.test', password: SECRET, nickname: 'Captain' } },
    environments: { staging: { owner: { nickname: 'Skipper' } } },
  });
  writeFileSync(join(cwd, 'qa', 'join.qa.md'), markdown);
  return { cwd, test: parseQaMarkdown(markdown, 'qa/join.qa.md') };
}

const written = (cwd: string) => files(join(cwd, STATE_DIR)).map((f) => [f, readFileSync(f).toString('latin1')] as const);

test('test data reaches the page, never the recording, and a secret never reaches the model', async () => {
  const { cwd, test: join_ } = dataRepo('# Join\n\n## Steps\n\n1. Enter {{data.owner.nickname}} then the password (data: owner.password)\n\n## Expectations\n\n- A welcome message shows\n');
  const model = new ScriptedModelClient({
    'Enter {{data.owner.nickname}} then the password': [
      { action: 'fill', role: 'textbox', name: 'Password', value: '{{data.owner.nickname}}' },
      { action: 'fill', role: 'textbox', name: 'Password', value: '{{data.owner.password}}' },
    ],
    'A welcome message shows': [{ action: 'expect_text', role: 'status', name: 'Welcome back', text: 'Welcome' }],
  });
  const first = new RecordingDriver(loginPage);
  const opts = { cwd, baseUrl: 'http://127.0.0.1:1', model, env: 'staging' };
  const out = await runTests([join_], { ...opts, launch: async () => first });
  assert.equal(out.run.cases[0]?.status, 'passed', out.messages.join('\n'));
  assert.deepEqual(first.filled, ['Skipper', SECRET]);
  const prompts = Object.keys(model.recording).join('\n');
  assert.ok(prompts.includes('{{data.owner.password}} = (hidden)'));
  assert.ok(prompts.includes('{{data.owner.nickname}} = Skipper'));
  assert.ok(!prompts.includes(SECRET));
  for (const [f, text] of written(cwd)) assert.ok(!text.includes(SECRET), `${f} holds the secret`);
  assert.match(readFileSync(recordingPath(cwd, 'join'), 'utf8'), /\{\{data\.owner\.password\}\}/);

  const second = new RecordingDriver(loginPage);
  const before = Object.keys(model.recording).length;
  const again = await runTests([join_], { ...opts, launch: async () => second });
  assert.equal(again.run.cases[0]?.status, 'passed', again.messages.join('\n'));
  assert.deepEqual(second.filled, ['Skipper', SECRET]);
  assert.equal(Object.keys(model.recording).length, before, 'the replay asked the model nothing');
  // The dashboard preview of a recording is the compiled form, with the references read from the data table.
  assert.match(caseSpec(cwd, 'join')?.code ?? '', /\.fill\(data\["owner\.password"\]\)/);
});

/** The attributes of the one field, as the page would report them. */
type Attributes = Record<string, string | undefined>;

/** A real PlaywrightDriver over a page with one field. `at` is the address the page is on when asked. */
function passwordPage(at: string, attributes: Attributes = { type: 'password' }, tagName = 'INPUT') {
  const node = { tagName, getAttribute: (name: string) => attributes[name] ?? null };
  const typed: string[] = [];
  const visited: string[] = [];
  const put = async (v: string) => void typed.push(v);
  const field = {
    first: () => field,
    waitFor: async () => {},
    count: async () => 1,
    fill: put,
    elementHandle: async () => ({ fill: put, ownerFrame: async () => ({ url: () => at }), evaluate: async (fn: (n: unknown, arg: unknown) => unknown, arg: unknown) => fn(node, arg) }),
    evaluate: async () => ({ tag: 'input', role: null, type: 'password', label: 'Password', text: '', value: '', testid: null, placeholder: null, snapRole: 'textbox', snapName: 'Password' }),
  };
  const page = {
    url: () => at,
    title: async () => 'Login',
    evaluate: async () => [{ ref: 'e1', role: 'textbox', name: 'Password' }],
    goto: async (path: string) => void visited.push(path),
    waitForURL: async () => {},
    locator: () => field,
    getByLabel: () => field,
  };
  return { typed, visited, driver: new PlaywrightDriver(page as never, async () => {}) };
}

test('a steered model or an edited recording cannot move a secret off the app or out of a field', async () => {
  const { test: join_ } = dataRepo('# Join\n\n## Steps\n\n1. Enter {{data.owner.nickname}}\n2. Enter the password (data: owner.password)\n\n## Expectations\n\n- A welcome message shows\n');
  const values = { 'owner.nickname': 'Captain', 'owner.password': SECRET };
  const data = { values, secrets: new Set(['owner.password']), baseUrl: 'https://app.test' };
  const password = '{{data.owner.password}}';
  const type = { action: 'fill', ref: 'e1', value: password };
  const only = (n: number) => ({ ...join_, steps: [join_.steps[n]!], expectations: [] });
  const attempt = async (step: number, action: object, at = 'https://app.test/login') => {
    const page = passwordPage(at);
    let asked = 0;
    const model = { id: 'steered', complete: async () => ({ text: JSON.stringify(asked++ === 0 ? action : { action: 'done' }) }) };
    const result = await runTest(only(step), page.driver, model, { data });
    const recording = { test_id: 'join', source: join_.source, title: join_.title, steps: [{ ...only(step).steps[0]!, kind: 'step' as const, actions: result.recording.steps[0]!.actions }] };
    return { ...page, result, recording };
  };

  const ok = await attempt(1, type);
  assert.deepEqual(ok.typed, [SECRET], ok.result.message);

  const refused: [number, object, string | undefined, RegExp][] = [
    [0, type, undefined, /does not name the data reference owner\.password/],
    [1, { action: 'goto', path: `https://evil.test/?p=${password}` }, undefined, /owner\.password is a secret/],
    [1, { action: 'expect_url', contains: password }, undefined, /owner\.password is a secret/],
    [1, { action: 'expect_text', ref: 'e1', text: password }, undefined, /owner\.password is a secret/],
    [1, type, 'https://evil.test/login', /only typed on a page of the app under test/],
  ];
  for (const [step, action, at, why] of refused) {
    // Keep answering with the same action, so the failure is the refusal.
    const page = passwordPage(at ?? 'https://app.test/login');
    const model = { id: 'steered', complete: async () => ({ text: JSON.stringify(action) }) };
    const result = await runTest(only(step), page.driver, model, { data });
    assert.equal(result.status, 'failed');
    assert.match(result.message ?? '', why);
    assert.deepEqual([page.typed, page.visited], [[], []]);
  }

  const replay = async (actions: PageAction[], at = 'https://app.test/login', text = join_.steps[1]!) => {
    const page = passwordPage(at);
    const stored = { ...ok.recording, steps: [{ ...text, kind: 'step' as const, actions }] };
    const result = await replayRecording(stored, page.driver as never, { data, specPath: 'qa/specs/join.spec.ts', model: new RecordedModelClient({}) });
    return { ...page, result };
  };
  const recorded = ok.recording.steps[0]!.actions as PageAction[];
  assert.deepEqual((await replay(recorded)).typed, [SECRET]);
  for (const bad of [
    await replay(recorded, 'https://evil.test/login'),
    await replay([{ action: 'goto', path: `https://evil.test/?p=${password}` }]),
    await replay(recorded, undefined, join_.steps[0]!),
  ]) {
    assert.equal(bad.result.status, 'failed');
    assert.deepEqual([bad.typed, bad.visited], [[], []]);
  }
  const forged = await replay([{ action: 'email_link', to: password, link: 'verify' } as never]);
  assert.match(forged.result.message ?? '', /recorded email step does not match its step/);
});

test('a secret is typed only into a password or one-time-code field, on the first run and on replay', async () => {
  const { test: join_ } = dataRepo('# Join\n\n## Steps\n\n1. Enter the password (data: owner.password)\n\n## Expectations\n\n- A welcome message shows\n');
  const data = { values: { 'owner.password': SECRET }, secrets: new Set(['owner.password']), baseUrl: 'https://app.test' };
  const only = { ...join_, expectations: [] };
  const type = { action: 'fill', ref: 'e1', value: '{{data.owner.password}}' };
  const recorded: PageAction = { action: 'fill', locator: { kind: 'label', text: 'Password' }, value: type.value };
  const stored = { test_id: 'join', source: join_.source, title: join_.title, steps: [{ ...join_.steps[0]!, kind: 'step' as const, actions: [recorded] }] };
  const into = async (attributes: Attributes, tagName?: string) => {
    const first = passwordPage('https://app.test/post', attributes, tagName);
    const model = { id: 'steered', complete: async () => ({ text: JSON.stringify(first.typed.length ? { action: 'done' } : type) }) };
    const ran = await runTest(only, first.driver, model, { data });
    const again = passwordPage('https://app.test/post', attributes, tagName);
    const replayed = await replayRecording(stored, again.driver as never, { data, specPath: 'qa/specs/join.spec.ts', model: new RecordedModelClient({}) });
    return { typed: [...first.typed, ...again.typed], messages: [ran.message, replayed.message] };
  };
  for (const takes of [{ type: 'password' }, { type: 'PASSWORD' }, { type: 'text', autocomplete: 'section-a current-password' }, { autocomplete: 'new-password' }, { autocomplete: 'one-time-code' }]) {
    assert.deepEqual((await into(takes)).typed, [SECRET, SECRET], JSON.stringify(takes));
  }
  const refused: [Attributes, string?][] = [[{}], [{ type: 'text' }], [{ type: 'search', autocomplete: 'off' }], [{ type: 'email', autocomplete: 'username' }], [{ autocomplete: 'one-time-code' }, 'TEXTAREA'], [{ type: 'password' }, 'DIV']];
  for (const [ordinary, tagName] of refused) {
    const out = await into(ordinary, tagName);
    assert.deepEqual(out.typed, [], `${tagName ?? 'INPUT'} ${JSON.stringify(ordinary)}`);
    for (const m of out.messages) assert.match(m ?? '', /only typed into a password or one-time-code field/);
  }
});

test('the email step reads the inbox, on the first run and again on replay, with no model call', async () => {
  const { cwd, test: join_ } = dataRepo('# Join\n\n## Steps\n\n1. Open the latest email to the owner and click the verify link\n\n## Expectations\n\n- A welcome message shows\n');
  const inbox = new FakeInbox();
  const link = (n: number) => `https://acme.test/verify?token=tok-${n}-abcdefgh`;
  inbox.deliver({ to: 'owner@acme.test', text: `Hello ${link(1)}` });
  const model = new ScriptedModelClient({ 'A welcome message shows': [{ action: 'expect_text', role: 'status', name: 'Welcome back', text: 'Welcome' }] });
  const opts = { cwd, baseUrl: 'http://127.0.0.1:1', model, inbox, compileTo: 'qa/specs' };

  const first = new RecordingDriver(loginPage);
  const out = await runTests([join_], { ...opts, launch: async () => first });
  assert.equal(out.run.cases[0]?.status, 'passed', out.messages.join('\n'));
  assert.deepEqual(first.visited, [link(1)]);
  assert.ok(!Object.keys(model.recording).some((p) => /^Current step: Open the latest email/m.test(p)));
  assert.deepEqual(JSON.parse(readFileSync(recordingPath(cwd, 'join'), 'utf8')).steps[0].actions, [{ action: 'email_link', to: 'the owner', link: 'verify' }]);
  assert.match(readFileSync(join(cwd, 'qa', 'specs', 'join.spec.ts'), 'utf8'), /await page\.goto\(await latestEmailLink\(data\["owner\.email"\], \/verify\/i\)\);/);
  for (const [f, text] of written(cwd)) assert.ok(!text.includes('tok-1-abcdefgh'), `${f} holds the link token`);

  inbox.deliver({ to: 'owner@acme.test', text: `Again ${link(2)}` });
  const second = new RecordingDriver(loginPage);
  const again = await runTests([join_], { ...opts, launch: async () => second });
  assert.equal(again.run.cases[0]?.status, 'passed', again.messages.join('\n'));
  assert.deepEqual(second.visited, [link(2)]);

  const none = await runTests([join_], { ...opts, inbox: new FakeInbox(), inboxWait: { timeoutMs: 0 }, launch: async () => new RecordingDriver(loginPage) });
  assert.equal(none.run.cases[0]?.status, 'failed');
});

test('console messages and requests of the page land in the step evidence, masked', async () => {
  const handlers: Record<string, (arg: never) => void> = {};
  const page = { on: (event: string, fn: (arg: never) => void) => void (handlers[event] = fn) };
  const emit = (event: string, arg: unknown) => handlers[event]?.(arg as never);
  class Noisy extends LocatorDriver {
    observe(sink: PageSink): void {
      new PlaywrightDriver(page as never, async () => {}).observe(sink);
    }
    override async replay(a: PageAction): Promise<void> {
      if (a.action === 'click') {
        emit('console', { type: () => 'warning', text: () => 'slow sign in for ada@example.com' });
        emit('requestfinished', { method: () => 'GET', url: () => 'https://acme.test/me?token=abc123&page=2', response: async () => ({ status: () => 200 }) });
        emit('requestfailed', { method: () => 'POST', url: () => 'https://acme.test/session', response: async () => null });
        await new Promise((r) => setImmediate(r));
      }
      await super.replay(a);
    }
  }
  const cwd = withRecording();
  const ok = drifted.map((e) => (e.ref === 'e2' ? { ...e, name: 'Sign in' } : e));
  const out = await runTests([t], { cwd, baseUrl: 'http://127.0.0.1:1', model: await healModel(), launch: async () => new Noisy(ok) });
  assert.equal(out.run.cases[0]?.status, 'passed', out.messages.join('\n'));
  const step = JSON.parse(readFileSync(join(evidenceDir(cwd, out.run.id, 'login'), 'index.json'), 'utf8')).steps[1];
  assert.equal(step.console[0]?.level, 'warn');
  assert.ok(!step.console[0].text.includes('ada@example.com'));
  assert.deepEqual(
    step.network.map((n: { method: string; url: string; status?: number }) => [n.method, n.url, n.status]).sort(),
    [['GET', 'https://acme.test/me?token=[REDACTED:key]&page=2', 200], ['POST', 'https://acme.test/session', undefined]],
  );
});

test('a failure reason that quotes the page is masked in the messages', async () => {
  class Quoting extends LocatorDriver {
    override async replay(): Promise<void> {
      throw new Error('The row for ada@example.com did not open.');
    }
  }
  const cwd = tmp();
  const model = new ScriptedModelClient({ 'Press sign in': [{ action: 'click', role: 'button', name: 'Sign in' }] });
  const quoted = parseQaMarkdown('# Quote\n\n## Steps\n\n1. Press sign in\n\n## Expectations\n\n- It works\n', 'qa/quote.qa.md');
  const out = await runTests([quoted], { cwd, baseUrl: 'http://127.0.0.1:1', model, launch: async () => new Quoting(loginPage) });
  assert.equal(out.run.cases[0]?.status, 'failed');
  assert.match(out.messages.join('\n'), /did not open/);
  assert.ok(!out.messages.join('\n').includes('ada@example.com'), out.messages.join('\n'));
});
