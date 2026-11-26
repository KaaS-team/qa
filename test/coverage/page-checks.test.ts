// Accessibility, performance and console checks against fixture pages, plus config and verdict merge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { a11yFindings, collectConsole, collectVitals, DEFAULTS, mergeFindings, parseCoverageConfig, performanceFindings, runAxe } from '../../src/coverage/index.ts';
import type { VerdictV1 } from '../../src/contracts/index.ts';

const verdict: VerdictV1 = {
  schema: 'verdict.v1', run_id: 'r1', pr: { repo: 'a/b', number: 1, head_sha: 'abcdef1', base_sha: 'abcdef2' },
  verdict: 'pass', affected_flows: ['checkout'], reasons: [], evidence_refs: [], for_agent: { summary: '', repro_steps: [], failing_tests: [] },
};

// A fixture page: it answers evaluate() the way the real page would for a known bad form.
function fakePage(vitals: object, axeViolations: object[]) {
  const handlers: Record<string, Array<(x: never) => void>> = {};
  return {
    url: () => 'https://shop.test/checkout',
    on(ev: string, cb: (x: never) => void) { (handlers[ev] ??= []).push(cb); },
    emit(ev: string, x: unknown) { for (const h of handlers[ev] ?? []) h(x as never); },
    async evaluate<T>(fn: string): Promise<T> {
      if (fn.includes('axe.run')) return { violations: axeViolations } as T;
      if (fn.includes('PerformanceObserver')) return vitals as T;
      return undefined as T;
    },
  };
}

test('axe violations at or above the bar block; below it only report', async () => {
  const page = fakePage({}, [
    { id: 'label', impact: 'critical', help: 'Form elements must have labels', nodes: [{ target: ['#email'] }] },
    { id: 'region', impact: 'moderate', help: 'Content should be in a landmark', nodes: [{ target: ['p'] }, { target: ['span'] }] },
  ]);
  const res = await runAxe(page, '/* axe source */');
  const f = a11yFindings(page.url(), res, 'serious');
  assert.deepEqual(f.map((x) => x.blocking), [true, false]);
  assert.match(f[1]?.message ?? '', /2 elements/);
});

test('slow vitals and console errors become findings', async () => {
  const page = fakePage({ lcpMs: 4100, cls: 0.02, ttfbMs: 300 }, []);
  const entries = collectConsole(page);
  page.emit('console', { type: () => 'error', text: () => 'Failed to load /api/cart' });
  page.emit('console', { type: () => 'log', text: () => 'hello' });
  page.emit('pageerror', new Error('boom'));
  const f = performanceFindings(page.url(), await collectVitals(page), entries, DEFAULTS.performance);
  assert.deepEqual(f.map((x) => x.kind), ['performance', 'console']);
  assert.match(f[1]?.message ?? '', /2 console errors/);
});

test('a healthy page has no findings', async () => {
  const page = fakePage({ lcpMs: 900, cls: 0, ttfbMs: 100 }, []);
  assert.deepEqual(performanceFindings(page.url(), await collectVitals(page), collectConsole(page), DEFAULTS.performance), []);
});

test('config merges over defaults and rejects bad values', () => {
  const c = parseCoverageConfig({ performance: { lcpMs: 1000 }, a11y: { failOn: 'minor' } });
  assert.equal(c.performance.lcpMs, 1000);
  assert.equal(c.performance.cls, DEFAULTS.performance.cls);
  assert.equal(c.a11y.failOn, 'minor');
  assert.throws(() => parseCoverageConfig({ visual: { pixelThreshold: 2 } }), /pixelThreshold/);
  assert.throws(() => parseCoverageConfig({ matrix: { locales: [] } }), /matrix axis/);
});

test('blocking findings fail a passing verdict and fill for_agent; non-blocking only add reasons', () => {
  const blocking = mergeFindings(verdict, [{ kind: 'a11y', flow: 'checkout', message: 'critical label', blocking: true, testId: 'checkout-1' }]);
  assert.equal(blocking.verdict, 'fail');
  assert.deepEqual(blocking.for_agent.failing_tests, ['checkout-1']);
  assert.match(blocking.reasons[0]?.message ?? '', /^\[a11y\]/);
  const soft = mergeFindings(verdict, [{ kind: 'a11y', flow: 'checkout', message: 'minor', blocking: false }]);
  assert.equal(soft.verdict, 'pass');
  assert.equal(soft.reasons.length, 1);
  assert.equal(mergeFindings(verdict, []), verdict);
});
