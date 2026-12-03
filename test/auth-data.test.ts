// Q7: TOTP vectors from RFC 6238, email and SMS flows against fakes, and test data resolution.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FakeInbox, FakeSms, HttpInbox, MailpitInbox, applyData, extractCode, extractLinks, listDataRefs,
  openLatestEmailLink, inboxFromConfig, parseEmailLinkStep, resolveDataSet, totpFromKey, totp, waitForEmail, TwilioSms,
  type FetchFn,
} from '../src/auth-data/index.ts';

// RFC 6238 appendix B, 8 digits.
const VECTORS: [number, string, 'sha1' | 'sha256' | 'sha512', string][] = [
  [59, '12345678901234567890', 'sha1', '94287082'],
  [59, '12345678901234567890123456789012', 'sha256', '46119246'],
  [59, '1234567890123456789012345678901234567890123456789012345678901234', 'sha512', '90693936'],
  [1111111109, '12345678901234567890', 'sha1', '07081804'],
  [1111111109, '12345678901234567890123456789012', 'sha256', '68084774'],
  [1111111109, '1234567890123456789012345678901234567890123456789012345678901234', 'sha512', '25091201'],
  [20000000000, '12345678901234567890', 'sha1', '65353130'],
  [20000000000, '12345678901234567890123456789012', 'sha256', '77737706'],
  [20000000000, '1234567890123456789012345678901234567890123456789012345678901234', 'sha512', '47863826'],
];

test('TOTP matches the RFC 6238 test vectors', () => {
  for (const [t, key, algorithm, want] of VECTORS) {
    assert.equal(totpFromKey(Buffer.from(key), { time: t * 1000, digits: 8, algorithm }), want, `${algorithm} at ${t}`);
  }
});

test('TOTP from a base32 seed gives six digits', () => {
  // base32 of "12345678901234567890"
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', { time: 59_000 }), '287082');
  assert.throws(() => totp('not*base32'), /base32/);
});

const MAIL_HTML = '<p>Hi</p><a href="https://app.test/help">Help</a> <a href="https://app.test/confirm?t=abc&amp;u=1">Confirm</a>';

test('open the latest email to X and click the confirm link', async () => {
  const inbox = new FakeInbox();
  inbox.deliver({ to: 'ada@example.test', html: '<a href="https://app.test/confirm?old=1">old</a>', receivedAt: 1 });
  inbox.deliver({ to: 'ada@example.test', html: MAIL_HTML, receivedAt: 2 });
  inbox.deliver({ to: 'bob@example.test', html: '<a href="https://app.test/confirm?bob=1">x</a>', receivedAt: 3 });
  const step = parseEmailLinkStep('open the latest email to ada@example.test and click the confirm link');
  assert.ok(step);
  const opened: string[] = [];
  const link = await openLatestEmailLink(inbox, step, async (u) => void opened.push(u));
  assert.equal(link, 'https://app.test/confirm?t=abc&u=1');
  assert.deepEqual(opened, [link]);
  assert.equal(parseEmailLinkStep('click the button'), undefined);
});

test('a link that does not match fails, and a missing email times out', async () => {
  const inbox = new FakeInbox();
  inbox.deliver({ to: 'a@x.test', text: 'see https://app.test/home.' });
  await assert.rejects(openLatestEmailLink(inbox, { to: 'a@x.test', linkMatch: /confirm/ }, async () => {}), /no matching link/);
  let t = 0;
  await assert.rejects(
    waitForEmail(inbox, 'none@x.test', { timeoutMs: 10, sleep: async () => void (t += 20), now: () => t }),
    /No email for none@x.test/,
  );
  assert.deepEqual(extractLinks({ text: 'go https://a.test/x, now', html: '' }), ['https://a.test/x']);
});

function fakeFetch(routes: Record<string, unknown>, seen: string[] = []): FetchFn {
  return async (url) => {
    seen.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    return { ok: key !== undefined, status: key ? 200 : 404, json: async () => (key ? routes[key] : {}) };
  };
}

test('mailpit provider reads search then message', async () => {
  const seen: string[] = [];
  const inbox = new MailpitInbox({
    baseUrl: 'http://localhost:8025/',
    fetch: fakeFetch({
      '/api/v1/search': { messages: [{ ID: 'm1' }] },
      '/api/v1/message/m1': { ID: 'm1', From: { Address: 'a@app.test' }, To: [{ Address: 'ada@example.test' }], Subject: 'Hi', Text: '', HTML: MAIL_HTML, Date: '2026-01-01T00:00:00Z' },
    }, seen),
  });
  const mail = await inbox.latest('ada@example.test');
  assert.equal(mail?.subject, 'Hi');
  assert.match(seen[0] ?? '', /query=to%3Aada%40example\.test/);
  assert.equal(await new MailpitInbox({ baseUrl: 'http://x', fetch: fakeFetch({ '/api/v1/search': { messages: [] } }) }).latest('z@x.test'), undefined);
  await assert.rejects(new MailpitInbox({ baseUrl: 'http://x', fetch: fakeFetch({}) }).latest('z@x.test'), /status 404/);
});

test('http provider returns the newest email', async () => {
  const mk = (id: string, receivedAt: number) => ({ id, to: ['a@x.test'], from: '', subject: id, text: '', html: '', receivedAt });
  const inbox = new HttpInbox({ url: 'http://mail.test/box?to={to}', fetch: fakeFetch({ '/box': { emails: [mk('old', 1), mk('new', 2)] } }) });
  assert.equal((await inbox.latest('a@x.test'))?.id, 'new');
});

test('repo config cannot pick which variable the inbox sends, or where it goes', async () => {
  const sent: (string | undefined)[] = [];
  const fetch: FetchFn = async (_url, init) => {
    sent.push(init?.headers?.['authorization']);
    return { ok: true, status: 200, json: async () => [] };
  };
  const env = { GITHUB_TOKEN: 'gh-value', KAAS_QA_INBOX_TOKEN: 'inbox-value', KAAS_QA_INBOX_ORIGIN: 'https://mail.corp.test' };
  const cfg = (url: string, header_ref = 'KAAS_QA_INBOX_TOKEN') => ({ provider: 'http' as const, url, header_ref });
  const good = 'https://mail.corp.test/box?to={to}';
  assert.throws(() => inboxFromConfig(cfg(good, 'GITHUB_TOKEN'), env, fetch), /must start with KAAS_QA_INBOX_/);
  assert.throws(() => inboxFromConfig(cfg(good, 'KAAS_QA_INBOX_ORIGIN'), env, fetch), /must start with KAAS_QA_INBOX_/);
  for (const url of ['https://evil.test/box?to={to}', 'https://mail.corp.test.evil.test/{to}', 'http://mail.corp.test/{to}', 'https://mail.corp.test@evil.test/{to}', 'https://{to}.corp.test/box']) {
    assert.throws(() => inboxFromConfig(cfg(url), env, fetch), /Set KAAS_QA_INBOX_ORIGIN/, url);
  }
  assert.throws(() => inboxFromConfig(cfg(good), { ...env, KAAS_QA_INBOX_ORIGIN: undefined }, fetch), /Set KAAS_QA_INBOX_ORIGIN/);
  assert.deepEqual(sent, []);
  await inboxFromConfig(cfg(good), env, fetch)?.latest('a@x.test');
  assert.deepEqual(sent, ['Bearer inbox-value']);
});

test('SMS fake and twilio provider yield the code', async () => {
  const sms = new FakeSms();
  sms.deliver({ to: '+15005550006', body: 'Your code is 482913.' });
  assert.equal(extractCode((await sms.latest('+15005550006'))?.body ?? ''), '482913');
  assert.equal(await sms.latest('+1999'), undefined);
  const seen: string[] = [];
  const twilio = new TwilioSms({
    accountSid: 'AC1', authToken: 't',
    fetch: fakeFetch({ Messages: { messages: [{ sid: 'SM1', to: '+1', from: '+2', body: 'code 1234', date_sent: '2026-01-01T00:00:00Z' }] } }, seen),
  });
  assert.equal((await twilio.latest('+1'))?.body, 'code 1234');
  assert.match(seen[0] ?? '', /Accounts\/AC1\/Messages\.json\?To=%2B1/);
});

test('data sets apply per-environment overrides and references', () => {
  const cfg = {
    sets: { signup: { name: 'Ada', plan: 'free' } },
    environments: { staging: { signup: { plan: 'pro' } } },
  };
  assert.deepEqual(resolveDataSet(cfg, 'signup'), { name: 'Ada', plan: 'free' });
  assert.deepEqual(resolveDataSet(cfg, 'signup', 'staging'), { name: 'Ada', plan: 'pro' });
  assert.deepEqual(resolveDataSet(cfg, 'signup', 'preview'), { name: 'Ada', plan: 'free' });
  const text = 'Sign up as {{data.signup.name}} on {{ data.signup.plan }}';
  assert.equal(applyData(text, cfg, 'staging'), 'Sign up as Ada on pro');
  assert.deepEqual(listDataRefs(text), ['signup.name', 'signup.plan']);
  assert.throws(() => applyData('{{data.signup.nope}}', cfg), /no key "nope"/);
  assert.throws(() => applyData('{{data.nope.x}}', cfg), /Unknown data set/);
});
