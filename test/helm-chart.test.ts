// The Helm chart renders with `helm template` when helm is present; otherwise its files are checked as text.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const chart = join(import.meta.dirname, '..', 'deploy', 'helm', 'kaas-qa');
const templates = readdirSync(join(chart, 'templates')).filter((f) => f.endsWith('.yaml'));
const read = (...p: string[]) => readFileSync(join(chart, ...p), 'utf8');
const hasHelm = spawnSync('helm', ['version', '--short']).status === 0;

/** Dotted key paths of a block-style YAML file (maps only, two-space indent). Enough for values.yaml. */
function keyPaths(yaml: string): Set<string> {
  const paths = new Set<string>();
  const stack: { indent: number; key: string }[] = [];
  for (const line of yaml.split('\n')) {
    const m = /^( *)([A-Za-z][\w-]*):(.*)$/.exec(line);
    if (!m) continue;
    const indent = m[1]!.length;
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    stack.push({ indent, key: m[2]! });
    paths.add(stack.map((s) => s.key).join('.'));
  }
  return paths;
}

const helm = (...args: string[]) => spawnSync('helm', ['template', 'rel', chart, ...args], { encoding: 'utf8' });
const RUNNER = ['--set', 'runner.enabled=true', '--set', 'runner.pollUrl=https://c.example.com/next', '--set', 'runner.resultsUrl=https://c.example.com/result', '--set', 'runner.tokenSecret=kaas-runner'];

test('helm template renders the dashboard, service and config', { skip: !hasHelm && 'helm is not installed' }, () => {
  const r = helm('--set', 'credentials.existingSecret=model-creds');
  assert.equal(r.status, 0, r.stderr);
  for (const kind of ['Deployment', 'Service', 'ConfigMap']) assert.match(r.stdout, new RegExp(`^kind: ${kind}$`, 'm'));
  assert.match(r.stdout, /secretName: model-creds/);
  assert.doesNotMatch(r.stdout, /kind: Secret$/m, 'the chart references a Secret by name and never creates one');
});

test('helm template renders the private runner only when enabled', { skip: !hasHelm && 'helm is not installed' }, () => {
  const off = helm();
  assert.equal(off.status, 0, off.stderr);
  assert.doesNotMatch(off.stdout, /component: runner/);
  const on = helm(...RUNNER);
  assert.equal(on.status, 0, on.stderr);
  assert.match(on.stdout, /component: runner/);
  assert.match(on.stdout, /name: "kaas-runner"/);
});

test('without helm, chart files are well formed and every value they read exists', { skip: hasHelm && 'helm renders the chart instead' }, () => {
  assert.match(read('Chart.yaml'), /^apiVersion: v2$/m);
  assert.match(read('Chart.yaml'), /^name: kaas-qa$/m);
  const known = keyPaths(read('values.yaml'));
  for (const file of templates) {
    const text = read('templates', file);
    assert.ok(!text.includes('\t'), `${file} has a tab`);
    assert.equal(text.split('{{').length, text.split('}}').length, `${file} has unbalanced braces`);
    const ifs = (text.match(/\{\{-? *(if|with|range|define)\b/g) ?? []).length;
    const ends = (text.match(/\{\{-? *end\b/g) ?? []).length;
    assert.equal(ifs, ends, `${file} has an unclosed block`);
    assert.match(text.replace(/\{\{[^}]*\}\}/g, ''), /^kind: \w+$/m, `${file} has no kind`);
    for (const [, ref] of text.matchAll(/\.Values\.([A-Za-z][\w.]*)/g)) assert.ok(known.has(ref!), `${file} reads .Values.${ref}, missing from values.yaml`);
  }
  for (const kind of ['Deployment', 'Service', 'ConfigMap']) assert.ok(templates.some((f) => new RegExp(`^kind: ${kind}$`, 'm').test(read('templates', f))), `no ${kind}`);
});

test('the chart holds no credential value and runs non-root', () => {
  const values = read('values.yaml');
  assert.match(values, /runAsNonRoot: true/);
  assert.match(values, /existingSecret: ""/);
  assert.doesNotMatch(values, /sk-[A-Za-z0-9]/);
  for (const file of templates) assert.doesNotMatch(read('templates', file), /^kind: Secret$/m);
});

const FULL = ['--set', 'litellm.enabled=true', '--set', 'litellm.existingSecret=llm-keys', '--set', 'langfuse.enabled=true', '--set', 'langfuse.existingSecret=lf-keys', '--set', 'runner.image.repository=registry.example.com/kaas-qa-runner', '--set', 'runner.image.tag=1.0.0', ...RUNNER];

test('helm template adds LiteLLM and Langfuse only when enabled', { skip: !hasHelm && 'helm is not installed' }, () => {
  const off = helm();
  assert.equal(off.status, 0, off.stderr);
  assert.doesNotMatch(off.stdout, /litellm|langfuse/);
  const on = helm(...FULL);
  assert.equal(on.status, 0, on.stderr);
  for (const c of ['litellm', 'langfuse-web', 'langfuse-worker', 'langfuse-postgres', 'langfuse-clickhouse', 'langfuse-redis', 'langfuse-minio']) assert.match(on.stdout, new RegExp(`component: ${c}`));
  assert.match(on.stdout, /image: "registry.example.com\/kaas-qa-runner:1.0.0"/);
  assert.doesNotMatch(on.stdout, /^kind: Secret$/m);
});

test('stack templates are optional, read secrets by reference and hold no value', () => {
  const values = read('values.yaml');
  assert.match(values, /^litellm:\n {2}enabled: false$/m);
  assert.match(values, /^langfuse:\n {2}enabled: false$/m);
  for (const f of ['litellm.yaml', 'langfuse.yaml', 'langfuse-stores.yaml']) {
    const t = read('templates', f);
    assert.match(t, /^\{\{- if \.Values\.(litellm|langfuse)\.enabled \}\}/, `${f} is gated`);
    assert.doesNotMatch(t, /(PASSWORD|KEY|SECRET|SALT)\w*\n\s+value:/, `${f} sets a secret as a plain value`);
  }
  assert.match(read('values.yaml'), /existingSecret: ""/);
  assert.match(read('templates', '_helpers.tpl'), /secretKeyRef/);
});

test('stack image versions match the compose kit', () => {
  const compose = readFileSync(join(import.meta.dirname, '..', 'deploy', 'compose', 'compose.yml'), 'utf8');
  const values = read('values.yaml');
  for (const [, img] of values.matchAll(/(?:image: |repository: |tag: )(\S+)/g)) {
    if (/(^|\/)(postgres|clickhouse|redis|minio)[:@]/.test(img!)) assert.ok(compose.includes(img!), `${img} differs from compose.yml`);
  }
  assert.match(values, /image: cgr\.dev\/chainguard\/minio@sha256:/);
  // The Langfuse web and worker tags follow the compose kit, so one pin moves both.
  const lf = [...compose.matchAll(/langfuse\/langfuse(?:-worker)?:(\S+)/g)].map((m) => m[1]);
  assert.equal(lf.length, 2);
  const tags = [...values.matchAll(/repository: langfuse\/langfuse(?:-worker)?\s+tag: (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(tags, lf);
});
