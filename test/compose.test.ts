// The self-host compose kit: every image pinned by version, and no secret value in the kit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const dir = join(import.meta.dirname, '..', 'deploy', 'compose');
const compose = readFileSync(join(dir, 'compose.yml'), 'utf8');
const env = readFileSync(join(dir, '.env.example'), 'utf8');
const images = [...compose.matchAll(/^\s+image:\s*(\S+)\s*$/gm)].map((m) => m[1]!);

test('the kit has qa, runner, litellm and the Langfuse stack', () => {
  for (const s of ['qa', 'runner', 'litellm', 'langfuse-web', 'langfuse-worker', 'postgres', 'clickhouse', 'redis', 'minio']) {
    assert.match(compose, new RegExp(`^  ${s}:$`, 'm'), `service ${s} missing`);
  }
});

test('every image is pinned by an exact version', () => {
  assert.ok(images.length >= 9, `found ${images.length} images`);
  for (const image of images) {
    if (/@sha256:[0-9a-f]{64}$/.test(image)) continue; // a digest pin is exact
    const tag = /:([^:/]+)$/.exec(image.replace(/\$\{[^}]*\}/g, (v) => (/:-([^}]+)\}/.exec(v)?.[1] ?? '')))?.[1];
    assert.ok(tag, `${image} has no tag`);
    assert.doesNotMatch(tag, /^(latest|main|stable|edge|\d+)$/, `${image} is not pinned`);
    assert.match(tag, /\d+\.\d+|RELEASE\.\d{4}/, `${image} has no version`);
  }
});

test('.env.example names secret files and holds no values', () => {
  const lines = env.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  const secretish = lines.filter((l) => /(PASSWORD|KEY|TOKEN|SALT|SECRET)/.test(l.split('=')[0]!));
  assert.ok(secretish.length >= 8, 'expected the secret file entries');
  for (const l of secretish) assert.match(l, /^[A-Z_]+_FILE=\.\/secrets\/[a-z_]+$/, `${l} is not a secret file path`);
  assert.doesNotMatch(env, /sk-|ghp_|[A-Fa-f0-9]{32,}/);
});

test('compose.yml holds no secret value', () => {
  for (const m of compose.matchAll(/^\s+([A-Z][A-Z0-9_]*):\s*(.*)$/gm)) {
    const [, key, value] = m as unknown as [string, string, string];
    if (!/(PASSWORD|SECRET|TOKEN|SALT|API_KEY|ACCESS_KEY|ENCRYPTION)/.test(key) || key.endsWith('_FILE') || key.endsWith('_ID')) continue;
    assert.fail(`${key} is set in compose.yml; read it from a secret file instead`);
  }
  for (const m of compose.matchAll(/^\s+MINIO_ROOT_PASSWORD_FILE:\s*(\S+)/gm)) assert.match(m[1]!, /^\/run\/secrets\//);
  assert.doesNotMatch(compose, /sk-|ghp_/);
});

test('every secret service mounts is declared from a file', () => {
  const declared = new Set([...compose.matchAll(/^  (\w+): \{file: "\$\{\w+_FILE:-\.\/secrets\/\w+\}"\}$/gm)].map((m) => m[1]!));
  assert.ok(declared.size >= 10);
  for (const m of compose.matchAll(/\/run\/secrets\/(\w+)/g)) assert.ok(declared.has(m[1]!), `${m[1]} is not declared`);
  for (const name of declared) assert.match(env, new RegExp(`^${name.toUpperCase()}_FILE=`, 'm'), `${name} missing from .env.example`);
});

test('Langfuse is new enough to keep hex OTLP/JSON trace ids', () => {
  // Langfuse 3.50 ran Buffer.from() on the hex trace id our exporter sends, so every trace landed under a
  // different id and the read-back found nothing. 3.227 keeps a string id as it is.
  for (const m of compose.matchAll(/langfuse\/langfuse(?:-worker)?:(\d+)\.(\d+)\.\d+/g)) {
    const [major, minor] = [Number(m[1]), Number(m[2])];
    assert.ok(major > 3 || (major === 3 && minor >= 227), `${m[0]} is older than 3.227`);
  }
  assert.equal([...compose.matchAll(/langfuse\/langfuse(?:-worker)?:/g)].length, 2);
});
