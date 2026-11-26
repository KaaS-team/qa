// The CLI dispatches by name, lists commands on --help and fails on an unknown command.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../src/cli/main.ts';
import { notImplemented } from '../src/cli/types.ts';

test('--help exits 0 and an unknown command exits 1', async (t) => {
  t.mock.method(console, 'log', () => {});
  assert.equal(await main(['--help']), 0);
  assert.equal(await main(['no-such-command']), 1);
});

test('a stub command exits 2 and names its owner', async () => {
  const lines: string[] = [];
  const ctx = { argv: [], cwd: '.', out: () => {}, err: (line: string) => lines.push(line) };
  assert.equal(await notImplemented('demo', 'Q1')(ctx), 2);
  assert.match(lines.join('\n'), /not implemented yet \(Q1\)/);
});

test('run with no arguments prints usage and exits 2', async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'error', (line: string) => lines.push(line));
  assert.equal(await main(['run']), 2);
  assert.match(lines.join('\n'), /usage: kaas-qa run/);
});
