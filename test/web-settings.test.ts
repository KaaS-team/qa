// Settings (ticket B08): /api/v1/settings/project describes models, observability, integrations and secrets, and no
// secret value ever leaves the API, whether it sits in a key file, inline in the config, or inside a URL. The page
// renders with textContent only and its view helpers never see a value. Runs without Astro or a browser.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apiRules, loadRoutes, routeApi } from '../src/dashboard/api/index.ts';
import { createStore } from '../src/dashboard/index.ts';
import { projectSettings, safeUrl } from '../src/dashboard/api/routes/settings-project.ts';
import { howToSet, integrationRows, modelRows, observabilityRows, routeRows, secretStatus, spend, traceLink } from '../web/src/components/settings/view.ts';

// Every value below is a secret. None of them may appear anywhere in any settings body.
const S = {
  modelKey: 'sk-model-SENTINEL-1111',
  lfPublic: 'pk-lf-SENTINEL-2222',
  lfSecret: 'sk-lf-SENTINEL-3333',
  webhook: 'https://hooks.slack.test/services/T000/B000/SENTINEL-4444',
  trackerToken: 'lin_api_SENTINEL-5555',
  inlineKey: 'sk-inline-SENTINEL-6666',
  inlineToken: 'tok-inline-SENTINEL-7777',
  urlPass: 'urlpass-SENTINEL-8888',
  urlQuery: 'query-SENTINEL-9999',
  lfUrlPass: 'lfpass-SENTINEL-AAAA',
  password: 'pw-SENTINEL-BBBB',
};

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'kaas-settings-'));
  mkdirSync(join(root, 'secrets'));
  writeFileSync(join(root, 'secrets/model.key'), S.modelKey);
  writeFileSync(join(root, 'secrets/lf-public'), S.lfPublic);
  writeFileSync(join(root, 'secrets/lf-secret'), S.lfSecret);
  writeFileSync(join(root, 'secrets/webhook'), S.webhook);
  writeFileSync(join(root, 'secrets/tracker'), S.trackerToken);
  mkdirSync(join(root, '.kaas-qa'));
  writeFileSync(
    join(root, '.kaas-qa/spend.jsonl'),
    [
      { at: '2026-12-01T00:00:00Z', provider: 'gateway', model: 'big', inputTokens: 1, outputTokens: 1, costUsd: 3.5 },
      { at: '2026-12-01T00:00:01Z', provider: 'gateway', model: 'small', inputTokens: 1, outputTokens: 1, costUsd: 0.5 },
      { at: '2026-12-01T00:00:02Z', provider: 'claude-api', model: 'x', inputTokens: 1, outputTokens: 1, costUsd: 100 },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n',
  );
  const config = {
    model: {
      provider: 'gateway',
      model: 'big',
      baseUrl: `https://user:${S.urlPass}@gateway.test/api/v1/?api_key=${S.urlQuery}#frag`,
      apiKeyFile: 'secrets/model.key',
      apiKey: S.inlineKey,
      routes: { plan: 'big', act: 'small', triage: `bad key ${S.inlineKey}` },
      prices: { big: { inputPerMTok: 3, outputPerMTok: 15 }, small: { inputPerMTok: 0.25, outputPerMTok: 1.25 } },
      budgetUsd: 5,
    },
    observe: { langfuse: { host: `https://lf:${S.lfUrlPass}@langfuse.test/`, publicKeyFile: 'secrets/lf-public', secretKeyFile: 'secrets/lf-secret', secretKey: S.lfSecret } },
    notify: { kind: 'teams', webhook_file: 'secrets/webhook', run_url: `https://ci.test/runs/{run}?token=${S.urlQuery}` },
    tracker: { tracker: 'linear', teamId: 'QA', tokenFile: 'secrets/tracker', token: S.inlineToken },
    logins: [{ id: 'admin', persona: 'Admin', secret_ref: 'QA_ADMIN', totp_ref: 'QA_ADMIN_TOTP', password: S.password }],
    inbox: { provider: 'http', url: 'https://inbox.test', header_ref: 'QA_INBOX_AUTH' },
  };
  writeFileSync(join(root, 'kaas-qa.config.json'), JSON.stringify(config, null, 2));
  return root;
}

const leaks = (text: string): string[] => Object.entries(S).filter(([, v]) => text.includes(v)).map(([k]) => k);

test('no settings route ever returns a secret value, from a key file, inline config or a URL', async () => {
  const root = workspace();
  const store = createStore(root);
  const routes = (await loadRoutes()).filter((r) => r.path.startsWith('/api/v1/settings'));
  assert.ok(routes.some((r) => r.path === '/api/v1/settings/project'));
  for (const r of routes) {
    const reply = await routeApi(store, 'GET', r.path);
    assert.equal(reply.status, 200, r.path);
    const text = JSON.stringify(reply.body);
    assert.deepEqual(leaks(text), [], `${r.path} leaked a secret`);
  }
  // Sanity: the sentinels are really on disk and in the config, so a careless route would have found them.
  assert.ok(leaks(readFileSync(join(root, 'kaas-qa.config.json'), 'utf8')).length >= 6);
});

test('settings/project names each secret by ref with a set flag, and flags inline secrets by path only', () => {
  const root = workspace();
  const s = projectSettings(root);
  assert.deepEqual(
    s.secrets.map((x) => [x.key, x.kind, x.ref, x.set]),
    [
      ['model.apiKeyFile', 'file', 'secrets/model.key', true],
      ['observe.langfuse.publicKeyFile', 'file', 'secrets/lf-public', true],
      ['observe.langfuse.secretKeyFile', 'file', 'secrets/lf-secret', true],
      ['notify.webhook_file', 'file', 'secrets/webhook', true],
      ['tracker.tokenFile', 'file', 'secrets/tracker', true],
      ['logins.admin.secret_ref', 'env', 'QA_ADMIN', null],
      ['logins.admin.totp_ref', 'env', 'QA_ADMIN_TOTP', null],
      ['inbox.header_ref', 'env', 'QA_INBOX_AUTH', null],
    ],
  );
  assert.deepEqual(s.warnings.sort(), ['logins[0].password', 'model.apiKey', 'observe.langfuse.secretKey', 'tracker.token']);
  writeFileSync(join(root, 'secrets/model.key'), '');
  assert.equal(projectSettings(root).secrets[0]?.set, false, 'an empty key file is not set');
});

test('settings/project reports models with routing per step, prices and spend against the cap', () => {
  const s = projectSettings(workspace());
  assert.equal(s.models.provider, 'gateway');
  assert.equal(s.models.model, 'big');
  assert.equal(s.models.base_url, 'https://gateway.test/api/v1');
  assert.deepEqual(s.models.routes, [
    { step: 'plan', model: 'big' },
    { step: 'act', model: 'small' },
  ]);
  assert.deepEqual(s.models.prices.map((p) => p.model), ['big', 'small']);
  assert.equal(s.models.budget_usd, 5);
  assert.equal(s.models.spent_usd, 4, 'gateway spend only, from .kaas-qa/spend.jsonl');
  assert.deepEqual(s.observability.langfuse, { host: 'https://langfuse.test', trace_url: 'https://langfuse.test/trace/{trace}', enabled: true });
  assert.deepEqual(s.integrations.notify, { kind: 'teams', run_url: 'https://ci.test/runs/%7Brun%7D', configured: true });
  assert.deepEqual(s.integrations.tracker, { tracker: 'linear', destination: 'QA', site: null, configured: true });
});

test('with no config the defaults show, and a broken config reports an error without content', () => {
  const empty = projectSettings(mkdtempSync(join(tmpdir(), 'kaas-settings-')));
  assert.equal(empty.exists, false);
  assert.equal(empty.models.provider, 'claude-cli');
  assert.deepEqual(empty.secrets, []);
  assert.equal(empty.observability.langfuse.enabled, false);
  const bad = mkdtempSync(join(tmpdir(), 'kaas-settings-'));
  writeFileSync(join(bad, 'kaas-qa.config.json'), `{"model": {"apiKey": "${S.inlineKey}"`);
  const b = projectSettings(bad);
  assert.equal(b.error, 'The config file cannot be read.');
  assert.deepEqual(leaks(JSON.stringify(b)), []);
});

test('safeUrl keeps scheme, host and path, and drops user info, query and fragment', () => {
  assert.equal(safeUrl('https://a:b@h.test:8443/x/?k=v#f'), 'https://h.test:8443/x');
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('not a url'), null);
  assert.equal(safeUrl(42), null);
});

test('every settings route needs settings.write', async () => {
  const rules = await apiRules();
  for (const r of (await loadRoutes()).filter((x) => x.path.startsWith('/api/v1/settings'))) {
    assert.equal(r.scope, 'settings.write', r.path);
    assert.equal(rules.find((x) => x.example === r.path)?.need, 'settings.write', r.path);
  }
});

test('the view helpers show status and how to set a secret, never a value', () => {
  const s = projectSettings(workspace());
  assert.deepEqual(spend(s.models), { text: '$4.00 of $5.00 (80%)', percent: 80, tone: 'wait' });
  assert.equal(spend({ ...s.models, spent_usd: 6 }).tone, 'fail');
  assert.equal(spend({ ...s.models, budget_usd: null }).text, '$4.00 spent, no cap');
  assert.deepEqual(routeRows(s.models).map((r) => r.value), ['big', 'small', 'Default (big)', 'Default (big)']);
  assert.deepEqual(routeRows(s.models).map((r) => r.label), ['Plan', 'Act', 'Judge', 'Triage'], 'labels are sentence case in the data, not by CSS');
  assert.equal(modelRows(s.models).find((r) => r.label === 'Gateway')?.value, 'https://gateway.test/api/v1');
  assert.equal(observabilityRows(s.observability)[0]?.tone, 'pass');
  assert.equal(traceLink(s.observability.langfuse.trace_url, 'abc'), 'https://langfuse.test/trace/abc');
  assert.deepEqual(integrationRows(s.integrations).map((r) => r.value), ['Connected', 'Files bugs to QA']);
  const [file, , , , , env] = s.secrets;
  assert.deepEqual(secretStatus(file!), { text: 'Set', tone: 'pass' });
  assert.deepEqual(secretStatus(env!), { text: 'Read at run time', tone: 'info' });
  assert.match(howToSet(file!), /Write the value to secrets\/model\.key/);
  assert.match(howToSet(env!), /Set QA_ADMIN in the environment/);
});

test('the page script builds nodes with textContent only and fetches the settings route', () => {
  const src = readFileSync('web/src/components/settings/settings.ts', 'utf8');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /getJson<ProjectSettings>\('settings\/project'\)/);
  const page = readFileSync('web/src/pages/settings/index.astro', 'utf8');
  assert.match(page, /<script src="\.\.\/\.\.\/components\/settings\/settings\.ts"><\/script>/);
  for (const id of ['models', 'observability', 'integrations', 'secrets']) assert.match(page, new RegExp(`<Section id="${id}"`));
  // The kaas.team base styles .lead as a large intro line, which made a one-line status read as the page heading.
  assert.doesNotMatch(page, /class="lead"/, 'the status line does not borrow the global .lead');
  const css = readFileSync('web/src/components/settings/settings.css', 'utf8');
  assert.doesNotMatch(css, /text-transform:\s*capitalize/, 'no Title Case by CSS: "Default Model" should read "Default model"');
});
