/** Accessibility: run axe-core on each visited page and turn violations into findings. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Impact } from './config.ts';
import type { Finding } from './findings.ts';

const ORDER: Impact[] = ['minor', 'moderate', 'serious', 'critical'];

export interface AxeViolation {
  id: string;
  impact?: Impact | null;
  help: string;
  helpUrl?: string;
  nodes: Array<{ target: unknown[] }>;
}

export interface AxeResults {
  violations: AxeViolation[];
}

/** The slice of a Playwright page this module needs. */
export interface EvalPage {
  url(): string;
  evaluate<T>(fn: string): Promise<T>;
}

/** Finds axe.min.js in the customer's project. axe-core is theirs to install, so kaas-qa adds no dependency. */
export function loadAxeSource(cwd: string): string {
  try {
    return readFileSync(createRequire(join(cwd, 'noop.js')).resolve('axe-core/axe.min.js'), 'utf8');
  } catch {
    throw new Error('axe-core is not installed in this project. Run: npm install --save-dev axe-core');
  }
}

export async function runAxe(page: EvalPage, axeSource: string): Promise<AxeResults> {
  await page.evaluate(axeSource);
  return page.evaluate<AxeResults>('axe.run(document, { resultTypes: ["violations"] }).then(r => ({ violations: r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, nodes: v.nodes.map(n => ({ target: n.target })) })) }))');
}

export function a11yFindings(pageUrl: string, results: AxeResults, failOn: Impact): Finding[] {
  const bar = ORDER.indexOf(failOn);
  return results.violations.map((v) => ({
    kind: 'a11y' as const,
    flow: pageUrl,
    blocking: ORDER.indexOf(v.impact ?? 'minor') >= bar,
    message: `${v.impact ?? 'minor'} ${v.id}: ${v.help} (${v.nodes.length} element${v.nodes.length === 1 ? '' : 's'})`,
  }));
}
