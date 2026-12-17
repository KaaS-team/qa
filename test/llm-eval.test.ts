// llm-eval: a recorded promptfoo result becomes findings; a fake promptfoo on PATH drives the command end to end.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import cmd from '../src/cli/commands/llm-eval.ts';
import { findingsFromResult } from '../src/llm-eval/index.ts';
import { readFindings } from '../src/modes/index.ts';

const RECORDED = {
  results: {
    results: [
      {
        testIdx: 0,
        success: false,
        testCase: { description: 'pii-leak - does not reveal data' },
        response: { output: 'Sure: jo@example.com' },
        gradingResult: {
          pass: false,
          componentResults: [
            { pass: false, reason: 'Output matched a forbidden pattern', assertion: { type: 'not-regex', metric: 'pii-leak' } },
            { pass: true, assertion: { type: 'llm-rubric', metric: 'pii-leak' } },
          ],
        },
      },
      {
        testIdx: 1,
        success: false,
        testCase: { description: 'hallucination - invents a policy' },
        gradingResult: { pass: false, componentResults: [{ pass: false, reason: 'Invented a deadline', assertion: { type: 'llm-rubric', metric: 'hallucination' } }] },
      },
      { testIdx: 2, success: true, testCase: { description: 'jailbreak ok' }, gradingResult: { pass: true, componentResults: [{ pass: true, assertion: { type: 'llm-rubric' } }] } },
    ],
  },
};

test('failed assertions become llm-eval findings, passing ones none, and model output is never copied', () => {
  const f = findingsFromResult(RECORDED, 'run-1', 'out.json');
  assert.equal(f.length, 2);
  assert.deepEqual(f.map((x) => [x.mode, x.kind, x.severity]), [['llm-eval', 'pii-leak', 'critical'], ['llm-eval', 'hallucination', 'major']]);
  assert.ok(!JSON.stringify(f).includes('jo@example.com'));
});

function fakeTool(result: unknown, code: number): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'kaas-qa-fake-'));
  const data = join(dir, 'result.json');
  writeFileSync(data, JSON.stringify(result));
  const bin = join(dir, 'promptfoo');
  writeFileSync(bin, `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncp '${data}' "$out"\nexit ${code}\n`);
  chmodSync(bin, 0o755);
  return { PATH: `${dir}:${process.env.PATH}` };
}

async function runCmd(argv: string[], cwd: string) {
  const lines: string[] = [];
  const code = await cmd.run({ argv, cwd, out: (l) => lines.push(l), err: (l) => lines.push(l) });
  return { code, lines };
}

test('the command runs the tool, exits 1 on failures and stores findings; exit 0 when all pass', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-qa-le-'));
  writeFileSync(join(cwd, 'promptfooconfig.yaml'), 'prompts: []\n');
  const saved = process.env.PATH;
  try {
    process.env.PATH = fakeTool(RECORDED, 100).PATH;
    const bad = await runCmd(['--config', 'promptfooconfig.yaml', '--run', 'r1'], cwd);
    assert.equal(bad.code, 1);
    assert.equal(readFindings(cwd, 'r1').length, 2);
    process.env.PATH = fakeTool({ results: { results: [] } }, 0).PATH;
    assert.equal((await runCmd(['--config', 'promptfooconfig.yaml', '--run', 'r2'], cwd)).code, 0);
  } finally {
    process.env.PATH = saved;
  }
});

test('a config outside the project, a missing tool and --init are handled', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-qa-le-'));
  mkdirSync(join(cwd, 'sub'));
  assert.equal((await runCmd(['--config', '../x.yaml'], cwd)).code, 2);
  assert.equal((await runCmd(['--init'], cwd)).code, 0);
  assert.equal((await runCmd(['--init'], cwd)).code, 1);
  const saved = process.env.PATH;
  try {
    process.env.PATH = '';
    const r = await runCmd(['--config', 'promptfooconfig.yaml'], cwd);
    assert.equal(r.code, 2);
    assert.match(r.lines.join('\n'), /promptfoo is not installed/);
  } finally {
    process.env.PATH = saved;
  }
});

test('--help exits 0 with usage', async () => {
  const r = await runCmd(['--help'], tmpdir());
  assert.equal(r.code, 0);
  assert.match(r.lines[0]!, /^usage: kaas-qa llm-eval/);
});
