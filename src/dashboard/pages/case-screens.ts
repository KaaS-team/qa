/**
 * Screenshots and accessibility for the case screens at 1440x900, light and dark. Needs Chromium, so it
 * runs outside `npm run check`, like src/dashboard/screens.ts.
 *
 *   node src/dashboard/pages/case-screens.ts --axe <path to axe.min.js> [--out docs/screens/c2] [--chromium <path>]
 *
 * Every screen gets an axe run (WCAG 2.2 AA and best practice), a check that nothing scrolls sideways,
 * and a keyboard check that the first Tab reaches the skip link. Form screens are reached by filling
 * and posting the form, the way a person would. Run now goes to a fake, so no run starts. Exits 1 on
 * any problem.
 */
import { chromium, type Page as PwPage } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { seedDemo } from '../demo.ts';
import { startDashboard } from '../server.ts';

export interface CaseScreen {
  name: string;
  path: string;
  empty?: boolean;
  /** Steps after the page loads, such as filling and posting a form. */
  act?: (page: PwPage) => Promise<void>;
}

export const CASE_SCREENS: CaseScreen[] = [
  { name: 'cases', path: '/cases' },
  { name: 'cases-filtered', path: '/cases?q=shopper&status=passed' },
  { name: 'cases-flaky', path: '/cases?flaky=1' },
  { name: 'cases-no-match', path: '/cases?q=wishlist' },
  { name: 'cases-empty', path: '/cases', empty: true },
  { name: 'case-detail', path: '/cases/checkout-card' },
  { name: 'case-flaky', path: '/cases/search-products' },
  { name: 'case-running', path: '/cases/login-email' },
  { name: 'case-saved', path: '/cases/contact-form?saved=1' },
  {
    name: 'case-run-error',
    path: '/cases/contact-form',
    act: async (p) => {
      await p.fill('#run-url', 'preview.acme-shop');
      await p.click('button:has-text("Run now")');
      await p.waitForLoadState();
    },
  },
  { name: 'new-test', path: '/cases/new' },
  {
    name: 'new-test-preview',
    path: '/cases/new',
    act: async (p) => {
      await p.fill('#new-title', 'A shopper returns an order');
      await p.fill('#new-goal', 'Make sure a signed in shopper can start a return and gets a return label.');
      await p.fill('#new-feature', 'returns');
      await p.fill('#new-preconditions', 'The shopper has one delivered order');
      await p.fill('#new-steps', 'Sign in as the shopper\nOpen Orders\nSelect Return on the latest order\nPick "Too small" as the reason\nConfirm the return');
      await p.fill('#new-expectations', 'A return label is ready to download\nThe order shows Return started');
      await p.fill('#new-tags', 'returns, smoke');
      await p.click('button[value="preview"]');
      await p.waitForLoadState();
    },
  },
  {
    name: 'new-test-errors',
    path: '/cases/new',
    act: async (p) => {
      await p.fill('#new-title', 'A shopper pays by card');
      await p.fill('#new-id', 'checkout-card');
      await p.click('button[value="save"]');
      await p.waitForLoadState();
    },
  },
];

const SCHEMES = ['light', 'dark'] as const;

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { axe: { type: 'string' }, out: { type: 'string', default: 'docs/screens/c2' }, chromium: { type: 'string' } } });
  if (!values.axe) {
    console.error('Pass --axe <path to axe.min.js> (npm i --no-save axe-core@4.14.0 puts it in node_modules/axe-core/).');
    return 1;
  }
  const axe = readFileSync(resolve(values.axe), 'utf8');
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const demo = mkdtempSync(join(tmpdir(), 'kaas-qa-c2-'));
  const emptyRoot = mkdtempSync(join(tmpdir(), 'kaas-qa-c2-empty-'));
  seedDemo(demo);
  const fake = { startRun: async () => ({ id: 'run-0043' }) };
  const server = await startDashboard({ root: demo, port: 0, log: () => {}, caseDeps: fake });
  const emptyServer = await startDashboard({ root: emptyRoot, port: 0, log: () => {}, caseDeps: fake });
  const port = (s: typeof server) => {
    const a = s.address();
    return typeof a === 'object' && a ? a.port : 0;
  };
  const browser = await chromium.launch(values.chromium ? { executablePath: values.chromium } : {});
  const problems: string[] = [];
  let shots = 0;
  try {
    for (const scheme of SCHEMES) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 2, bypassCSP: true });
      const page = await ctx.newPage();
      for (const s of CASE_SCREENS) {
        await page.goto(`http://127.0.0.1:${port(s.empty ? emptyServer : server)}${s.path}`);
        if (s.act) await s.act(page);
        const where = `${s.name} ${scheme}`;
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (overflow > 0) problems.push(`${where}: page scrolls sideways by ${overflow}px`);
        await page.addScriptTag({ content: axe });
        const result = (await page.evaluate(async () => {
          const w = window as unknown as { axe: { run: (ctx: Document, o: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
          return w.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
        })) as { violations: { id: string; nodes: { target: string[] }[] }[] };
        for (const v of result.violations) problems.push(`${where}: axe ${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
        await page.screenshot({ path: join(out, `${s.name}-1440-${scheme}.png`), fullPage: true });
        shots++;
        await page.keyboard.press('Tab');
        const first = await page.evaluate(() => document.activeElement?.textContent ?? '');
        if (first.trim() !== 'Skip to content') problems.push(`${where}: first Tab reached "${first.trim()}", not the skip link`);
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
    emptyServer.close();
    rmSync(demo, { recursive: true, force: true });
    rmSync(emptyRoot, { recursive: true, force: true });
  }
  console.log(`${shots} screenshots in ${values.out}`);
  console.log(`axe: ${CASE_SCREENS.length} screens x ${SCHEMES.length} themes, ${problems.length} problems`);
  for (const p of problems) console.log(`  ${p}`);
  return problems.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
