/** Compiles a recorded mobile run to a Maestro flow, so CI replays it with `maestro test` and no model. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

/** How a mobile action finds an element. Accessibility id is the most stable, text the fallback. */
export interface MobileSelector {
  accessibilityId?: string;
  text?: string;
}

export type MobileAction =
  | { action: 'tap'; selector: MobileSelector }
  | { action: 'input'; selector: MobileSelector; value: string }
  | { action: 'expect_visible'; selector: MobileSelector }
  | { action: 'scroll'; direction?: 'down' | 'up' };

export interface MobileRecording {
  test_id: string;
  title: string;
  app_id: string;
  steps: { text: string; actions: MobileAction[] }[];
}

export const DEFAULT_MAESTRO_DIR = '.maestro';

/** A YAML double-quoted scalar. JSON string escapes are valid YAML. */
const q = (s: string): string => JSON.stringify(s);

function selectorYaml(sel: MobileSelector, pad: string): string[] {
  if (sel.accessibilityId) return [`${pad}id: ${q(sel.accessibilityId)}`];
  if (sel.text) return [`${pad}text: ${q(sel.text)}`];
  throw new Error('A mobile action needs an accessibilityId or text selector.');
}

function actionYaml(a: MobileAction): string[] {
  switch (a.action) {
    case 'tap':
      return ['- tapOn:', ...selectorYaml(a.selector, '    ')];
    case 'input':
      // Maestro's inputText types into the focused field, so tap the field first.
      return ['- tapOn:', ...selectorYaml(a.selector, '    '), `- inputText: ${q(a.value)}`];
    case 'expect_visible':
      return ['- assertVisible:', ...selectorYaml(a.selector, '    ')];
    case 'scroll':
      return a.direction === 'up' ? ['- scrollUntilVisible:', '    element:', '      text: ".*"', '    direction: UP'] : ['- scroll'];
    default:
      throw new Error(`Unknown mobile action: ${(a as { action: string }).action}`);
  }
}

/** The Maestro YAML for one recording. */
export function compileMaestro(rec: MobileRecording): string {
  if (!rec.app_id) throw new Error('The recording has no app_id.');
  const lines = [`appId: ${q(rec.app_id)}`, `name: ${q(rec.title)}`, '---', '- launchApp'];
  for (const step of rec.steps) {
    lines.push(`# ${step.text.replace(/[\r\n]+/g, ' ')}`);
    for (const a of step.actions) lines.push(...actionYaml(a));
  }
  return lines.join('\n') + '\n';
}

/** Reads a recording file, writes `<outDir>/<test>.yaml` under cwd, returns the repo-relative path. */
export function compileMobileRecording(file: string, o: { cwd: string; outDir?: string }): string {
  const rec = JSON.parse(readFileSync(file, 'utf8')) as MobileRecording;
  const name = (rec.test_id || basename(file, extname(file))).replace(/[^A-Za-z0-9._-]/g, '-');
  if (name.includes('..')) throw new Error('The test id is not a valid file name.');
  const dir = o.outDir ?? DEFAULT_MAESTRO_DIR;
  mkdirSync(join(o.cwd, dir), { recursive: true });
  const rel = join(dir, `${name}.yaml`);
  writeFileSync(join(o.cwd, rel), compileMaestro(rec));
  return rel;
}
