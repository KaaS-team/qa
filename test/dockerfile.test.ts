// The container image: multi-stage, slim, browsers installed, non-root, healthcheck on the dashboard port.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const text = readFileSync(join(import.meta.dirname, '..', 'Dockerfile'), 'utf8');
const lines = text.replace(/\\\n/g, ' ').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const last = (instruction: string) => lines.filter((l) => l.toUpperCase().startsWith(`${instruction} `)).at(-1);

test('the image ends as a non-root user', () => {
  const user = last('USER');
  assert.ok(user, 'no USER instruction');
  const who = user.split(/\s+/)[1]!.split(':')[0]!;
  assert.ok(who !== 'root' && who !== '0', `final USER is ${who}`);
  const after = lines.slice(lines.indexOf(user) + 1).filter((l) => /^(RUN|COPY|ADD)\b/i.test(l));
  assert.deepEqual(after, [], 'nothing should run as root after USER');
});

test('it is multi-stage on a slim node image with Playwright browsers', () => {
  const froms = lines.filter((l) => /^FROM /i.test(l));
  assert.ok(froms.length >= 2, 'expected a build stage and a runtime stage');
  assert.ok(froms.every((f) => /node:\$\{NODE_VERSION\}-.*slim|^FROM build\b/i.test(f)), froms.join('\n'));
  assert.match(text, /playwright[^\n]*install[^\n]*chromium|install --with-deps chromium/);
  assert.match(text, /^ARG NODE_VERSION=22$/m);
});

test('the healthcheck probes the dashboard port', () => {
  const hc = last('HEALTHCHECK');
  assert.ok(hc, 'no HEALTHCHECK');
  assert.match(hc, /127\.0\.0\.1:4410/);
  assert.match(text, /^EXPOSE 4410$/m);
  assert.match(text, /"--port", "4410"/);
});

test('the image sets no provider credential', () => {
  assert.doesNotMatch(text, /API_KEY|ANTHROPIC|sk-/);
});
