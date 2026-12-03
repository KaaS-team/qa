// A new user walks the README commands: help on each command, then the error paths they hit first.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli/main.ts';
import { loadCommands } from '../src/cli/registry.ts';

const BIN = fileURLToPath(new URL('../src/cli/bin.ts', import.meta.url));

/** Runs the CLI as a user does, in a folder outside any git repo, and returns everything it printed. */
function kaas(cwd: string, ...argv: string[]) {
  const r = spawnSync(process.execPath, [BIN, ...argv], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(cwd) },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'kaas-walk-'));
}

test('every command answers --help and -h with its usage on stdout and exit 0', async (t) => {
  const out: string[] = [];
  const err: string[] = [];
  t.mock.method(console, 'log', (l: unknown) => out.push(String(l)));
  t.mock.method(console, 'error', (l: unknown) => err.push(String(l)));
  const commands = await loadCommands();
  assert.ok(commands.length > 10);
  const asks = commands.flatMap((c) => [[c.name, '--help'], [c.name, '-h']]);
  asks.push(['mcp', 'configure', '--help'], ['coverage', 'visual', '--help'], ['run', 'qa', '--url', 'http://x', '--help']);
  for (const argv of asks) {
    out.length = 0;
    err.length = 0;
    const code = await main(argv);
    const said = `kaas-qa ${argv.join(' ')}: exit ${code}, stdout ${JSON.stringify(out)}, stderr ${JSON.stringify(err)}`;
    assert.equal(code, 0, said);
    assert.match(out.join('\n'), new RegExp(`usage: kaas-qa ${argv[0]}`, 'i'), said);
    assert.deepEqual(err, [], said);
  }
});

test('a value after -- that reads --help is passed to the command, not taken as help', async (t) => {
  const err: string[] = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', (l: unknown) => err.push(String(l)));
  assert.equal(await main(['compile', '--', '--help']), 1);
  assert.match(err.join('\n'), /--help does not exist/);
});

test('file-bug --help names the fields its input file needs', async (t) => {
  const out: string[] = [];
  t.mock.method(console, 'log', (l: unknown) => out.push(String(l)));
  assert.equal(await main(['file-bug', '--help']), 0);
  for (const field of ['tracker', 'project', 'teamId', 'tokenFile', 'bug', 'flow', 'title']) {
    assert.match(out.join('\n'), new RegExp(`\\b${field}\\b`), `file-bug --help does not mention ${field}`);
  }
});

test('verdict and pr outside a git repo say so in one line instead of dumping git usage', () => {
  const cwd = scratch();
  const runs = [
    kaas(cwd, 'verdict', '--base', 'main', '--repo', 'acme/shop', '--number', '1'),
    kaas(cwd, 'pr', '--base', 'main', '--url', 'http://127.0.0.1:9', '--repo', 'acme/shop', '--number', '1'),
  ];
  for (const r of runs) {
    assert.equal(r.code, 1, r.err);
    assert.doesNotMatch(r.err, /usage: git|Command failed|fatal:/, r.err);
    assert.match(r.err, /not a git repository/);
    assert.equal(r.err.trim().split('\n').length, 1, r.err);
  }
});

test('verdict with a ref that does not exist names the refs and prints no git output', () => {
  const cwd = scratch();
  const git = (...a: string[]) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(cwd, 'a.txt'), 'a\n');
  git('add', '.');
  git('-c', 'user.email=qa@example.com', '-c', 'user.name=qa', 'commit', '-qm', 'one');
  const r = kaas(cwd, 'verdict', '--base', 'no-such-ref', '--repo', 'acme/shop', '--number', '1');
  assert.equal(r.code, 1, r.err);
  assert.doesNotMatch(r.err, /usage: git|Command failed|fatal:/, r.err);
  assert.match(r.err, /git could not compare no-such-ref and HEAD/);
  assert.equal(r.err.trim().split('\n').length, 1, r.err);
});

test('file-bug without a tokenFile says which field is missing', () => {
  const cwd = scratch();
  writeFileSync(join(cwd, 'bug.json'), JSON.stringify({ tracker: 'linear', teamId: 'T1', bug: { flow: 'contact', title: 'No thanks message' } }));
  const r = kaas(cwd, 'file-bug', 'bug.json');
  assert.equal(r.code, 1, r.err);
  assert.doesNotMatch(r.err, /ENOENT/, r.err);
  assert.match(r.err, /tokenFile/);
});
