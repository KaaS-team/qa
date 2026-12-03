/**
 * Screenshots and accessibility for every dashboard screen. Needs Chromium, so it runs in its own CI job
 * (.github/workflows/dashboard.yml), not in `npm run check`.
 *
 *   node src/dashboard/screens.ts --axe <path to axe.min.js> [--out reports/cloud/Q12] [--chromium <path>]
 *
 * For each screen, at 1280x800 and 390x844, in light and dark: a full-page screenshot, an axe run
 * (WCAG 2.2 AA rules), a check that nothing scrolls sideways, and a keyboard check that Tab reaches the
 * main content. Exits 1 on any violation.
 */
import { chromium } from '@playwright/test';
import { mkdtempSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { seedDemo } from './demo.ts';
import { CASE_SCREENS } from './pages/case-screens.ts';
import { startDashboard } from './server.ts';

export interface Screen {
  name: string;
  path: string;
  /** Fill these fields, by name, then submit the form: for a form's error state. */
  fill?: Record<string, string>;
}

export const SCREENS: Screen[] = [
  { name: 'overview', path: '/' },
  { name: 'runs', path: '/runs' },
  { name: 'runs-failed', path: '/runs?status=failed' },
  { name: 'run', path: '/runs/run-0042' },
  { name: 'run-running', path: '/runs/run-0043' },
  { name: 'evidence', path: '/runs/run-0042/cases/checkout-card' },
  { name: 'evidence-step', path: '/runs/run-0042/cases/checkout-card?step=1' },
  { name: 'cases', path: '/cases' },
  { name: 'case', path: '/cases/checkout-card' },
  { name: 'issues', path: '/issues' },
  { name: 'issue', path: '/issues/issue-1' },
  { name: 'issue-file', path: '/issues/issue-1/file?to=jira' },
  { name: 'prs', path: '/prs' },
  { name: 'pr', path: '/prs/318' },
  { name: 'coverage', path: '/coverage' },
  { name: 'schedules', path: '/schedules' },
  { name: 'admin-users', path: '/admin/users' },
  { name: 'admin-roles', path: '/admin/roles' },
  { name: 'admin-audit', path: '/admin/audit' },
  { name: 'not-found', path: '/no-such-page' },
  { name: 'empty-runs', path: '/runs?empty=1' },
  // C2 case screens that need no form post; src/dashboard/pages/case-screens.ts covers the rest at 1440.
  ...CASE_SCREENS.filter((s) => !s.act && !s.empty).map((s) => ({ name: `c2-${s.name}`, path: s.path })),
  // C3: setup, app map and schedules. A name starting with empty- reads an empty workspace.
  { name: 'setup', path: '/setup' },
  { name: 'empty-setup', path: '/setup' },
  { name: 'setup-app', path: '/setup/app' },
  { name: 'empty-setup-app', path: '/setup/app' },
  { name: 'setup-app-error', path: '/setup/app', fill: { url: 'staging.acme-shop' } },
  { name: 'setup-environments', path: '/setup/environments' },
  { name: 'setup-environments-edit', path: '/setup/environments?edit=staging' },
  { name: 'empty-setup-environments', path: '/setup/environments' },
  { name: 'setup-logins', path: '/setup/logins' },
  { name: 'setup-logins-error', path: '/setup/logins', fill: { persona: 'Support agent', secret_ref: 'hunter2-not-a-ref' } },
  { name: 'empty-setup-logins', path: '/setup/logins' },
  { name: 'setup-inbox', path: '/setup/inbox' },
  { name: 'empty-setup-inbox', path: '/setup/inbox' },
  { name: 'map', path: '/map' },
  { name: 'map-gaps', path: '/map?show=gaps' },
  { name: 'empty-map', path: '/map' },
  { name: 'schedules-new', path: '/schedules/new' },
  { name: 'schedules-new-error', path: '/schedules/new', fill: { name: '', freq: 'custom', cron: 'every night' } },
  { name: 'schedule', path: '/schedules/nightly' },
  { name: 'schedule-paused', path: '/schedules/weekly-full' },
  { name: 'empty-schedules', path: '/schedules' },
];

const VIEWPORTS = [
  { label: '1280', width: 1280, height: 800 },
  { label: '390', width: 390, height: 844 },
];
const SCHEMES = ['light', 'dark'] as const;

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      axe: { type: 'string' },
      out: { type: 'string', default: 'reports/cloud/Q12' },
      chromium: { type: 'string' },
      // --viewport 1440x900 shoots one size instead of the defaults; --only a,b picks screens by name.
      viewport: { type: 'string' },
      only: { type: 'string' },
    },
  });
  const sized = values.viewport ? /^(\d+)x(\d+)$/.exec(values.viewport) : undefined;
  if (values.viewport && !sized) {
    console.error('--viewport takes a size like 1440x900.');
    return 1;
  }
  const viewports = sized ? [{ label: String(sized[1]), width: Number(sized[1]), height: Number(sized[2]) }] : VIEWPORTS;
  const wanted = values.only ? new Set(values.only.split(',')) : undefined;
  const screens = SCREENS.filter((s) => !wanted || wanted.has(s.name));
  if (!values.axe) {
    console.error('Pass --axe <path to axe.min.js> (npm i --no-save axe-core@4.14.0 puts it in node_modules/axe-core/).');
    return 1;
  }
  const axe = readFileSync(resolve(values.axe), 'utf8');
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });

  const demo = mkdtempSync(join(tmpdir(), 'kaas-qa-dash-'));
  const emptyRoot = mkdtempSync(join(tmpdir(), 'kaas-qa-dash-empty-'));
  seedDemo(demo);
  const server = await startDashboard({ root: demo, port: 0, log: () => {} });
  const emptyServer = await startDashboard({ root: emptyRoot, port: 0, log: () => {} });
  const port = (s: typeof server) => {
    const a = s.address();
    return typeof a === 'object' && a ? a.port : 0;
  };
  const browser = await chromium.launch(values.chromium ? { executablePath: values.chromium } : {});
  const problems: string[] = [];
  let shots = 0;
  try {
    for (const vp of viewports) {
      for (const scheme of SCHEMES) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: scheme, deviceScaleFactor: 1, bypassCSP: true });
        const page = await ctx.newPage();
        for (const s of screens) {
          const base = `http://127.0.0.1:${port(s.name.startsWith('empty-') ? emptyServer : server)}${s.path}`;
          await page.goto(base);
          if (s.fill) {
            for (const [name, value] of Object.entries(s.fill)) {
              const el = page.locator(`[name="${name}"]`).first();
              if ((await el.getAttribute('type')) === 'radio') await page.locator(`[name="${name}"][value="${value}"]`).check({ force: true });
              else await el.fill(value);
            }
            // Wait for the form's own navigation: waitForLoadState alone returns at once, because the page
            // before the submit is already loaded, and the checks below then measured the half-parsed next page.
            await Promise.all([page.waitForEvent('framenavigated'), page.locator('main form button[type="submit"][data-variant="primary"]').first().click()]);
            await page.waitForLoadState('load');
          }
          const where = `${s.name} ${vp.label} ${scheme}`;
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          if (overflow > 0) problems.push(`${where}: page scrolls sideways by ${overflow}px`);
          await page.addScriptTag({ content: axe });
          const result = (await page.evaluate(async () => {
            const w = window as unknown as { axe: { run: (ctx: Document, o: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
            return w.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
          })) as { violations: { id: string; nodes: { target: string[] }[] }[] };
          for (const v of result.violations) problems.push(`${where}: axe ${v.id} at ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
          await page.screenshot({ path: join(out, `${s.name}-${vp.label}-${scheme}.png`), fullPage: true });
          shots++;
          // Keyboard: the first Tab lands on the skip link, Enter moves focus to main.
          await page.keyboard.press('Tab');
          const first = await page.evaluate(() => document.activeElement?.textContent ?? '');
          if (first.trim() !== 'Skip to content') problems.push(`${where}: first Tab reached "${first.trim()}", not the skip link`);
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
    emptyServer.close();
    rmSync(demo, { recursive: true, force: true });
    rmSync(emptyRoot, { recursive: true, force: true });
  }
  console.log(`${shots} screenshots in ${values.out}`);
  console.log(`axe: ${screens.length} screens x ${viewports.length} sizes x ${SCHEMES.length} themes, ${problems.length} problems`);
  for (const p of problems) console.log(`  ${p}`);
  return problems.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
