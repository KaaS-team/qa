// The Tests page chat (ticket B03): suggested-test cards from the knowledge graph, a draft *.qa.md from the chat that
// the compiler reads, an approve diff, and secrets by ref name only. Runs over the demo workspace, no browser or model.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { routeApi } from '../src/dashboard/api/index.ts';
import { draftFromChat, holdsSecret, lineDiff, suggest, type DraftReply, type Suggestion } from '../src/dashboard/api/routes/tests.ts';
import { createStore, seedDemo } from '../src/dashboard/index.ts';
import { parseQaMarkdown } from '../src/runner/markdown.ts';
import { approveLabel, canApprove, compileCommand, draftPath, forget, type Draft } from '../web/src/components/tests/view.ts';

const root = mkdtempSync(join(tmpdir(), 'kaas-web-tests-'));
seedDemo(root);
const store = createStore(root);

const get = async (path: string) => routeApi(store, 'GET', `/api/v1/${path}`);
const draftOf = async (path: string) => ((await get(path)).body as { draft: DraftReply }).draft;

test('the tests route lists the qa/*.qa.md files', async () => {
  const r = await get('tests');
  assert.equal(r.status, 200);
  const ids = (r.body as { tests: { id: string; source: string }[] }).tests.map((t) => t.id).sort();
  assert.deepEqual(ids, ['checkout-card', 'contact-form', 'login-email', 'search-products']);
});

test('suggested-test cards are the knowledge graph features no test covers, with logins as secret refs', async () => {
  const r = await get('tests/suggestions');
  assert.equal(r.status, 200);
  const { app, suggestions } = r.body as { app: string; suggestions: Suggestion[] };
  assert.equal(app, 'acme-shop');
  assert.deepEqual(suggestions.map((s) => s.id), ['returns', 'wishlist'], 'checkout, login and search already have tests');
  const returns = suggestions[0]!;
  assert.equal(returns.persona, 'shopper');
  assert.equal(returns.secret_ref, 'QA_SHOPPER_LOGIN');
  assert.match(returns.why, /needs a signed in user/);
  assert.deepEqual(returns.steps, ['Open the Returns page at /account/returns']);
  assert.deepEqual(suggest(undefined, []), []);
});

test('a chat from a card drafts a *.qa.md the compiler reads, as a diff that creates the file', async () => {
  const q = new URLSearchParams({ from: 'returns' });
  for (const s of ['Select Start a return, then pick the blue mug', 'Expect the return label is offered', 'call it A shopper returns a mug']) q.append('say', s);
  const d = await draftOf(`tests/draft?${q}`);
  assert.deepEqual(d.errors, []);
  assert.equal(d.id, 'a-shopper-returns-a-mug');
  assert.equal(d.path, 'qa/a-shopper-returns-a-mug.qa.md');
  assert.equal(d.exists, false);
  const t = parseQaMarkdown(d.markdown, d.path);
  assert.equal(t.title, 'A shopper returns a mug');
  assert.equal(t.flow, 'returns');
  assert.equal(t.persona, 'shopper');
  assert.deepEqual(t.steps.map((s) => s.text), ['Open the Returns page at /account/returns', 'Select Start a return', 'Pick the blue mug']);
  assert.deepEqual(t.expectations, ['The Returns page loads without an error', 'The return label is offered']);
  assert.deepEqual(t.preconditions, ['Signed in as shopper with the secret QA_SHOPPER_LOGIN']);
  assert.deepEqual(d.secrets, ['QA_SHOPPER_LOGIN']);
  assert.ok(d.diff.length > 0 && d.diff.every((l) => l.op === '+'), 'a new file is all additions');
  assert.equal(d.reply.length, 4);
});

test('naming an existing test makes the approve diff an edit of that file', async () => {
  const q = new URLSearchParams({ id: 'search-products' });
  for (const s of ['call it A shopper searches for a product', 'Open the home page', 'Search for "mug"', 'expect at least one mug is listed', 'expect the price shows']) q.append('say', s);
  const d = await draftOf(`tests/draft?${q}`);
  assert.equal(d.exists, true);
  assert.deepEqual(d.errors, []);
  const changed = d.diff.filter((l) => l.op !== ' ');
  assert.ok(changed.some((l) => l.op === '+' && l.text === '- The price shows'));
  assert.ok(changed.every((l) => l.op === '+' || /^(flow:|- At least)/.test(l.text)), JSON.stringify(changed));
  assert.equal(approveLabel(d as Draft).startsWith('Edits qa/search-products.qa.md'), true);
});

test('a message that holds a secret value is withheld and never reaches the draft or the reply', async () => {
  for (const secret of ['the password is hunter2!', 'use token sk-live-abcdefghijklmnop', 'pay with 4242 4242 4242 4242', 'api_key=zz9-plural-z-alpha']) {
    assert.equal(holdsSecret(secret), true, secret);
    const q = new URLSearchParams({ from: 'wishlist' });
    q.append('say', 'Open the wishlist');
    q.append('say', secret);
    const r = await get(`tests/draft?${q}`);
    const body = JSON.stringify(r.body);
    const value = secret.split(/\s|=/).pop() as string;
    assert.ok(!body.includes(value), `the API echoed ${value}`);
    const d = (r.body as { draft: DraftReply }).draft;
    assert.deepEqual(d.withheld, [1]);
    assert.match(d.reply.at(-1) ?? '', /secret value.*QA_SHOPPER_LOGIN/);
  }
  for (const fine of ['Enter "Ada" as the name', 'Pay with the test card', 'log in as shopper', 'Open the password reset page']) assert.equal(holdsSecret(fine), false, fine);
});

test('log in as names a known login by persona and secret ref; an unknown one is refused', async () => {
  const d = draftFromChat({ messages: ['log in as shopper', 'Open the account page', 'expect the name shows'], knowledge: knowledgeOf() });
  assert.deepEqual(d.secrets, ['QA_SHOPPER_LOGIN']);
  assert.match(d.markdown, /^persona: shopper$/m);
  const bad = draftFromChat({ messages: ['log in as admin', 'Open it', 'expect ok'], knowledge: knowledgeOf() });
  assert.deepEqual(bad.secrets, []);
  assert.match(bad.reply[0] ?? '', /no login for admin.*Known: shopper/);
});

test('a draft with no check or a bad id cannot be approved, and bad requests answer 4xx', async () => {
  const d = await draftOf('tests/draft?say=Open+the+home+page');
  assert.match(d.errors.join(' '), /at least one check/);
  assert.equal(canApprove(d as Draft), false);
  assert.equal(approveLabel(d as Draft), d.errors[0]);
  const bad = await draftOf('tests/draft?id=Bad%20Id&say=Open+it&say=expect+ok');
  assert.match(bad.errors.join(' '), /lowercase letters/);
  assert.equal((await get('tests/draft?from=nope')).status, 404);
  assert.equal((await get(`tests/draft?${'say=x&'.repeat(41)}`)).status, 400);
  const undo = draftFromChat({ messages: ['Open the home page', 'Click buy', 'undo', 'expect home shows'] });
  assert.equal(undo.markdown.includes('Click buy'), false);
});

test('lineDiff keeps shared lines and marks adds and removes', () => {
  assert.deepEqual(lineDiff('a\nb\nc\n', 'a\nx\nc\n'), [
    { op: ' ', text: 'a' },
    { op: '-', text: 'b' },
    { op: '+', text: 'x' },
    { op: ' ', text: 'c' },
  ]);
  assert.deepEqual(lineDiff('', 'a\n'), [{ op: '+', text: 'a' }]);
});

test('the page helpers build the draft query, drop withheld messages and name the compile command', () => {
  assert.equal(draftPath({ from: '', id: '', messages: [] }), 'tests/draft');
  assert.equal(draftPath({ from: 'returns', id: ' my-id ', messages: ['a b', 'c&d'] }), 'tests/draft?from=returns&id=my-id&say=a+b&say=c%26d');
  const { chat, dropped } = forget({ from: '', id: '', messages: ['one', 'secret', 'three'] }, [1]);
  assert.deepEqual(chat.messages, ['one', 'three']);
  assert.equal(dropped, 1);
  assert.equal(compileCommand({ path: 'qa/x.qa.md' } as Draft), 'kaas-qa compile qa/x.qa.md');
});

test('the page wires the chat through a script file, writes text only, and never sends a secret value', () => {
  const page = readFileSync('web/src/pages/tests/index.astro', 'utf8');
  assert.match(page, /import Chat from '\.\.\/\.\.\/components\/tests\/Chat\.astro'/);
  const chat = readFileSync('web/src/components/tests/Chat.astro', 'utf8');
  assert.match(chat, /<script src="\.\/chat\.ts"><\/script>/);
  const js = readFileSync('web/src/components/tests/chat.ts', 'utf8');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.match(js, /forget\(chat, d\.withheld\)/);
});

function knowledgeOf() {
  return JSON.parse(readFileSync(join(root, '.kaas-qa/knowledge/acme-shop.json'), 'utf8'));
}
