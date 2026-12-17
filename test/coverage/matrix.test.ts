// Persona and locale matrix: expansion, context options, bounded parallel runs; and the CLI and MCP entry.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contextOptions, encodePng, expandMatrix, initScript, parseCoverageConfig, runCoverage, runMatrix } from '../../src/coverage/index.ts';
import { setWorkspace } from '../../src/mcp/workspace.ts';
import coverageTool from '../../src/mcp/tools/coverage.ts';

const cfg = parseCoverageConfig({ matrix: { personas: ['guest', 'admin'], locales: ['en-US', 'ar-EG'], directions: ['ltr', 'rtl'], textScales: [1, 2], viewports: [{ name: 'phone', width: 390, height: 844 }] } });

test('the matrix is the product of its axes', () => {
  const cells = expandMatrix(cfg.matrix);
  assert.equal(cells.length, 2 * 2 * 2 * 2 * 1);
  assert.equal(new Set(cells.map((c) => c.id)).size, cells.length);
  const c = cells.find((x) => x.locale === 'ar-EG' && x.direction === 'rtl' && x.textScale === 2);
  assert.deepEqual(contextOptions(c!), { locale: 'ar-EG', viewport: { width: 390, height: 844 } });
  assert.match(initScript(c!), /200%.*rtl|rtl/s);
});

test('cells run in parallel up to the limit, in order, and one failure does not stop the rest', async () => {
  const cells = expandMatrix(cfg.matrix);
  let active = 0;
  let peak = 0;
  const results = await runMatrix(cells, 3, async (cell) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (cell.persona === 'admin' && cell.direction === 'rtl' && cell.textScale === 2) throw new Error('layout broke');
    return cell.id;
  });
  assert.equal(peak, 3);
  assert.deepEqual(results.map((r) => r.cell.id), cells.map((c) => c.id));
  assert.equal(results.filter((r) => !r.ok).length, 2);
  assert.equal(results.find((r) => !r.ok)?.error, 'layout broke');
});

test('coverage CLI: matrix, visual compare and approve, and usage', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'kaas-cov-'));
  writeFileSync(join(cwd, 'kaas-qa.config.json'), JSON.stringify({ coverage: { visual: { dir: 'shots', triage: false }, matrix: { locales: ['en-US', 'de-DE'] } } }));
  assert.deepEqual((await runCoverage(['matrix'], cwd)).lines.length, 2);
  const img = (v: number) => encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(v) });
  mkdirSync(join(cwd, 'shots', 'actual'), { recursive: true });
  writeFileSync(join(cwd, 'shots', 'actual', 'home.png'), img(255));
  assert.equal((await runCoverage(['visual', 'compare'], cwd)).code, 0);
  assert.equal((await runCoverage(['visual', 'approve'], cwd)).lines[0], 'approved home');
  writeFileSync(join(cwd, 'shots', 'actual', 'home.png'), img(0));
  const r = await runCoverage(['visual', 'compare'], cwd);
  assert.equal(r.code, 1);
  assert.match(r.lines[0] ?? '', /changed\s+home/);
  assert.equal((await runCoverage([], cwd)).code, 1);
  // The MCP tool runs in the workspace, never in a folder the caller names.
  setWorkspace(cwd);
  const viaTool = (await coverageTool.handler({ args: ['visual', 'compare'] })) as { code: number };
  assert.equal(viaTool.code, 1);
});
