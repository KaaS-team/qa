// The published package works: pack it, install the tarball in a temp app, and drive the installed
// kaas-qa bin. Source tests run the .ts files, so they cannot catch what only breaks in dist/.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const root = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string };
const commands = readdirSync(join(root, 'src/cli/commands'))
  .filter((f) => f.endsWith('.ts'))
  .map((f) => f.slice(0, -3));

let tmp = '';
let app = '';
let bin = '';

before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'kaas-qa-built-'));
  // npm pack runs prepack, which builds dist/ from the current source.
  const out = execFileSync('npm', ['pack', '--json', '--pack-destination', tmp], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const [packed] = JSON.parse(out.slice(out.indexOf('['))) as { filename: string }[];
  const filename = packed!.filename;
  app = join(tmp, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{ "name": "app", "private": true }\n');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline', join(tmp, filename)], { cwd: app, stdio: 'ignore' });
  bin = join(app, 'node_modules/.bin/kaas-qa');
});

after(() => rmSync(tmp, { recursive: true, force: true }));

const kaas = (args: string[], cwd = app) => {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
};
const MISSING = /Cannot find module|ERR_MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION/;

test('no relative import in the installed dist still names a .ts file', () => {
  const dist = join(app, 'node_modules', pkg.name, 'dist');
  const bad: string[] = [];
  for (const f of readdirSync(dist, { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.js')) continue;
    for (const m of readFileSync(join(dist, f), 'utf8').matchAll(/(?:from|import\()\s*['"](\.[^'"]*\.ts)['"]/g)) bad.push(`${f}: ${m[1]}`);
  }
  assert.deepEqual(bad, []);
});

// explore and pr reject --help with their own message instead of a usage line; either proves the
// installed command module loaded.
test('every installed command answers --help', () => {
  assert.ok(commands.length > 10);
  for (const c of commands) {
    const { text } = kaas([c, '--help']);
    assert.doesNotMatch(text, MISSING, c);
    assert.match(text, new RegExp(`usage|kaas-qa ${c}:`, 'i'), `${c} --help: ${text}`);
  }
});

test('installed run and compile load the runner and compiler', () => {
  const run = kaas(['run', 'missing.qa.md', '--url', 'http://127.0.0.1:9']);
  const compile = kaas(['compile', 'missing.qa.md']);
  for (const r of [run, compile]) {
    assert.doesNotMatch(r.text, MISSING);
    // findTests lives in the lazily loaded runner, so this message means the import worked.
    assert.match(r.text, /missing\.qa\.md does not exist/);
    assert.equal(r.code, 1);
  }
});

test('installed mcp configure writes the client config', () => {
  const r = kaas(['mcp', 'configure', '--client', 'claude-code']);
  assert.doesNotMatch(r.text, MISSING);
  assert.equal(r.code, 0, r.text);
  const json = JSON.parse(readFileSync(join(app, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
  assert.ok(json.mcpServers['kaas-qa'], JSON.stringify(json));
});

test('installed dashboard demo serves, with its video', async () => {
  const child = spawn(bin, ['dashboard', '--demo', 'demo', '--port', '0'], { cwd: app });
  try {
    const url = await new Promise<string>((done, fail) => {
      let seen = '';
      const timer = setTimeout(() => fail(new Error(`no dashboard URL: ${seen}`)), 30_000);
      const read = (b: Buffer) => {
        seen += b.toString();
        const m = /Dashboard on (http:\/\/\S+\/)/.exec(seen);
        if (m) {
          clearTimeout(timer);
          done(m[1]!);
        }
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('exit', () => fail(new Error(`dashboard exited: ${seen}`)));
    });
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /kaas-qa/);
    const videos = readdirSync(join(app, 'demo'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.webm'));
    assert.ok(videos.length > 0, 'the demo seeded no video: src/dashboard/demo-video.webm is missing from the pack');
    assert.ok(existsSync(join(app, 'demo', videos[0]!)));
  } finally {
    child.kill('SIGTERM');
  }
});
