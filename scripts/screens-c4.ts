/**
 * Screenshots and axe for the issue and pull request screens (C4), at 1440x900 in light and dark.
 * Needs Chromium, so it is not part of `npm run check`.
 *
 *   node scripts/screens-c4.ts --axe node_modules/axe-core/axe.min.js [--out docs/screens/c4] [--chromium <path>]
 *
 * Three workspaces: the --demo seed, an empty one, and the demo with Jira set up (a token file that exists).
 * Each screen gets an axe run (WCAG 2.2 AA and best practice), a sideways scroll check and a keyboard
 * check that the first Tab reaches the skip link. Exits 1 on any problem.
 */
import { chromium } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { seedDemo } from '../src/dashboard/demo.ts';
import { startDashboard } from '../src/dashboard/server.ts';

type Root = 'demo' | 'empty' | 'jira';
export const C4_SCREENS: { name: string; path: string; root: Root }[] = [
  { name: 'issues', path: '/issues', root: 'demo' },
  { name: 'issues-all', path: '/issues?status=all', root: 'demo' },
  { name: 'issues-filtered-empty', path: '/issues?status=fixed&severity=critical', root: 'demo' },
  { name: 'issues-empty', path: '/issues', root: 'empty' },
  { name: 'issue', path: '/issues/issue-1', root: 'demo' },
  { name: 'issue-fixed', path: '/issues/issue-2', root: 'demo' },
  { name: 'issue-by-hand', path: '/issues/issue-3', root: 'demo' },
  { name: 'issue-file-jira-dry-run', path: '/issues/issue-1/file?to=jira', root: 'demo' },
  { name: 'issue-file-linear-dry-run', path: '/issues/issue-1/file?to=linear', root: 'demo' },
  { name: 'issue-file-jira-ready', path: '/issues/issue-1/file?to=jira', root: 'jira' },
  { name: 'issue-file-unknown', path: '/issues/issue-1/file?to=asana', root: 'demo' },
  { name: 'issue-not-found', path: '/issues/issue-404', root: 'demo' },
  { name: 'prs', path: '/prs', root: 'demo' },
  { name: 'prs-fail', path: '/prs?verdict=fail', root: 'demo' },
  { name: 'prs-empty', path: '/prs', root: 'empty' },
  { name: 'pr-fail', path: '/prs/318', root: 'demo' },
  { name: 'pr-checking', path: '/prs/319', root: 'demo' },
  { name: 'pr-pass', path: '/prs/317', root: 'demo' },
  { name: 'pr-unverified', path: '/prs/316', root: 'demo' },
  { name: 'pr-skipped', path: '/prs/314', root: 'demo' },
];

const SCHEMES = ['light', 'dark'] as const;

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { axe: { type: 'string' }, out: { type: 'string', default: 'docs/screens/c4' }, chromium: { type: 'string' } } });
  if (!values.axe) {
    console.error('Pass --axe <path to axe.min.js> (npm i --no-save axe-core@4.14.0 puts it in node_modules/axe-core/).');
    return 1;
  }
  const axe = readFileSync(resolve(values.axe), 'utf8');
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });

  const roots: Record<Root, string> = {
    demo: mkdtempSync(join(tmpdir(), 'kaas-c4-demo-')),
    empty: mkdtempSync(join(tmpdir(), 'kaas-c4-empty-')),
    jira: mkdtempSync(join(tmpdir(), 'kaas-c4-jira-')),
  };
  seedDemo(roots.demo);
  seedDemo(roots.jira);
  writeFileSync(join(roots.jira, '.kaas-qa', 'jira.key'), 'placeholder\n');
  writeFileSync(join(roots.jira, '.kaas-qa', 'trackers.json'), JSON.stringify({ jira: { site: 'https://acme.atlassian.net', project: 'SHOP', email: 'qa@acme.test', tokenFile: '.kaas-qa/jira.key' } }));

  const servers = await Promise.all((Object.keys(roots) as Root[]).map(async (k) => [k, await startDashboard({ root: roots[k], port: 0, log: () => {} })] as const));
  const port: Record<string, number> = {};
  for (const [k, s] of servers) {
    const a = s.address();
    port[k] = typeof a === 'object' && a ? a.port : 0;
  }
  const browser = await chromium.launch(values.chromium ? { executablePath: values.chromium } : {});
  const problems: string[] = [];
  let shots = 0;
  try {
    for (const scheme of SCHEMES) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1, bypassCSP: true });
      const page = await ctx.newPage();
      for (const s of C4_SCREENS) {
        await page.goto(`http://127.0.0.1:${port[s.root]}${s.path}`);
        const where = `${s.name} ${scheme}`;
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (overflow > 0) problems.push(`${where}: page scrolls sideways by ${overflow}px`);
        await page.addScriptTag({ content: axe });
        const result = (await page.evaluate(async () => {
          const w = window as unknown as { axe: { run: (ctx: Document, o: unknown) => Promise<unknown> } };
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
    for (const [, s] of servers) s.close();
    for (const r of Object.values(roots)) rmSync(r, { recursive: true, force: true });
  }
  console.log(`${shots} screenshots in ${values.out}`);
  console.log(`axe: ${C4_SCREENS.length} screens x ${SCHEMES.length} themes at 1440x900, ${problems.length} problems`);
  for (const p of problems) console.log(`  ${p}`);
  return problems.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
