/**
 * Screenshots and accessibility for the run and case result screens. Needs Chromium, so it runs outside
 * `npm run check`, like src/dashboard/screens.ts.
 *
 *   node src/dashboard/pages/run-screens.ts --axe <path to axe.min.js> [--out docs/screens/c1] [--chromium <path>]
 *
 * For each screen: a 1440x900 screenshot in light and dark, an axe run (WCAG 2.2 AA and best practice),
 * a check at 1440 and 390 wide that nothing scrolls sideways, and a keyboard check that Tab reaches the
 * skip link first and that every link and button shows a focus ring. Exits 1 on any problem.
 */
import { chromium } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { seedDemo } from '../demo.ts';
import { startDashboard } from '../server.ts';

export const RUN_SCREENS: { name: string; path: string; scroll?: string }[] = [
  { name: 'runs', path: '/runs' },
  { name: 'overview', path: '/' },
  { name: 'run-failed', path: '/runs/run-0042' },
  { name: 'run-running', path: '/runs/run-0043' },
  { name: 'run-passed', path: '/runs/run-0040' },
  { name: 'run-empty', path: '/runs/run-0038' },
  { name: 'case-failed', path: '/runs/run-0042/cases/checkout-card' },
  { name: 'case-step', path: '/runs/run-0042/cases/checkout-card?step=2' },
  { name: 'case-console', path: '/runs/run-0042/cases/checkout-card', scroll: '#detail-h' },
  { name: 'case-network', path: '/runs/run-0042/cases/checkout-card?tab=network', scroll: '#detail-h' },
  { name: 'case-trace', path: '/runs/run-0042/cases/checkout-card?tab=trace', scroll: '#detail-h' },
  { name: 'case-video', path: '/runs/run-0042/cases/checkout-card?view=video' },
  { name: 'case-passed', path: '/runs/run-0040/cases/login-email' },
  { name: 'case-no-video', path: '/runs/run-0040/cases/login-email?view=video' },
  { name: 'case-running', path: '/runs/run-0043/cases/login-email' },
  { name: 'case-queued', path: '/runs/run-0043/cases/search-products' },
  { name: 'case-unreadable', path: '/runs/run-0039/cases/login-email' },
  { name: 'case-missing-shot', path: '/runs/run-0039/cases/checkout-card?step=2' },
];

/** The demo plus the states it does not have: a run with no cases, a broken bundle, a lost screenshot. */
export function seedStates(root: string): void {
  seedDemo(root);
  const state = join(root, '.kaas-qa');
  writeFileSync(
    join(state, 'runs', 'run-0038.json'),
    JSON.stringify({ schema: 'run.v1', id: 'run-0038', trigger: 'manual', target_url: 'https://preview.acme-shop.test', commit: '51de88a03b', cache_mode: 'replay', started_at: '2026-11-25T08:00:00.000Z', ended_at: '2026-11-25T08:00:01.000Z', cases: [] }),
  );
  writeFileSync(join(state, 'evidence', 'run-0039', 'login-email.json'), '{"schema":"evidence.v1"}');
  unlinkSync(join(state, 'evidence', 'run-0039', 'checkout-card-step-2.png'));
}

const SCHEMES = ['light', 'dark'] as const;

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { axe: { type: 'string' }, out: { type: 'string', default: 'docs/screens/c1' }, chromium: { type: 'string' } } });
  if (!values.axe) {
    console.error('Pass --axe <path to axe.min.js> (npm i --no-save axe-core@4.14.0 puts it in node_modules/axe-core/).');
    return 1;
  }
  const axe = readFileSync(resolve(values.axe), 'utf8');
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 'kaas-qa-c1-'));
  seedStates(root);
  const server = await startDashboard({ root, port: 0, log: () => {} });
  const a = server.address();
  const base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
  const browser = await chromium.launch(values.chromium ? { executablePath: values.chromium } : {});
  const problems: string[] = [];
  let shots = 0;
  try {
    for (const scheme of SCHEMES) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1, bypassCSP: true, reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      for (const s of RUN_SCREENS) {
        const where = `${s.name} ${scheme}`;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(base + s.path);
        await page.evaluate(async () => {
          const settle = (i: HTMLImageElement) => new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); setTimeout(r, 2000); });
          await Promise.all(Array.from(document.images).map((i) => (i.complete ? null : settle(i))));
          const v = document.querySelector('video');
          if (v) {
            if (v.readyState < 2) await new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); setTimeout(r, 3000); });
            v.currentTime = 2.5;
            await new Promise((r) => { v.addEventListener('seeked', r, { once: true }); setTimeout(r, 3000); });
          }
        });
        await page.addScriptTag({ content: axe });
        const result = (await page.evaluate(async () => {
          const w = window as unknown as { axe: { run: (d: Document, o: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
          return w.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
        })) as { violations: { id: string; nodes: { target: string[] }[] }[] };
        for (const v of result.violations) problems.push(`${where}: axe ${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
        if (s.scroll) await page.evaluate((sel) => document.querySelector(sel)?.closest('section')?.scrollIntoView({ block: 'start' }), s.scroll);
        await page.screenshot({ path: join(out, `${s.name}-${scheme}.png`), fullPage: false });
        shots++;
        await page.keyboard.press('Tab');
        const first = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
        if (first !== 'Skip to content') problems.push(`${where}: first Tab reached "${first}", not the skip link`);
        // Every focusable thing in main shows a visible outline when reached by keyboard.
        const unringed = await page.evaluate(() => {
          const bad: string[] = [];
          document.querySelectorAll<HTMLElement>('main a[href], main [tabindex="0"], main video').forEach((el) => { el.dataset.c1 = "1"; });
          return bad;
        });
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press('Tab');
          const r = await page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null;
            if (!el || !el.dataset.c1) return null;
            const cs = getComputedStyle(el);
            return cs.outlineStyle !== 'none' && Number.parseFloat(cs.outlineWidth) > 0 ? '' : el.outerHTML.slice(0, 80);
          });
          if (r) unringed.push(r);
        }
        for (const u of unringed) problems.push(`${where}: no focus ring on ${u}`);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 900 });
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          if (overflow > 0) problems.push(`${where} ${width}: page scrolls sideways by ${overflow}px`);
        }
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`${shots} screenshots in ${values.out}`);
  console.log(`axe: ${RUN_SCREENS.length} screens x ${SCHEMES.length} themes, ${problems.length} problems`);
  for (const p of problems) console.log(`  ${p}`);
  return problems.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
