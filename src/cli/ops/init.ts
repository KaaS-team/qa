/** `kaas-qa init`: writes the config, a first plain-English test and the chosen industry packs into a repo. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE } from '../../runner/run.ts';

/** The packs folder shipped with kaas-qa. The same relative path holds from src/ and from dist/. */
export const PACKS_DIR = fileURLToPath(new URL('../../../packs/', import.meta.url));
/** Where init puts the tests in the customer repo. */
export const QA_DIR = 'qa';

/** Pack names: each folder under packs/ with a tests/ folder and a data.json. */
export function packNames(dir = PACKS_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'tests')) && existsSync(join(dir, d.name, 'data.json')))
    .map((d) => d.name)
    .sort();
}

const CONFIG = `${JSON.stringify({ cache_mode: 'live' }, null, 2)}\n`;

const FIRST_TEST = `---
id: home-loads
flow: home
tags: smoke
---
# The home page loads

## Steps

1. Open the home page

## Expectations

- The page shows the product name
`;

export interface InitOptions {
  cwd: string;
  /** Pack names, or `all`. */
  packs: string[];
  /** Overwrite files that already exist. */
  force?: boolean;
  packsDir?: string;
}

export interface InitResult {
  written: string[];
  /** Files that existed and were left alone. */
  kept: string[];
}

/** Writes each file unless it exists. Returns repo-relative paths. Throws on an unknown pack before writing anything. */
export function init(o: InitOptions): InitResult {
  const dir = o.packsDir ?? PACKS_DIR;
  const known = packNames(dir);
  const wanted = o.packs.includes('all') ? known : [...new Set(o.packs)];
  const unknown = wanted.filter((p) => !known.includes(p));
  if (unknown.length > 0) throw new Error(`Unknown pack: ${unknown.join(', ')}. Packs: ${known.join(', ')}, or all.`);

  const files: [string, string][] = [
    [CONFIG_FILE, CONFIG],
    [join(QA_DIR, 'home-loads.qa.md'), FIRST_TEST],
  ];
  for (const pack of wanted) {
    const src = join(dir, pack);
    for (const f of readdirSync(join(src, 'tests')).filter((n) => n.endsWith('.qa.md')).sort()) {
      files.push([join(QA_DIR, 'packs', pack, f), readFileSync(join(src, 'tests', f), 'utf8')]);
    }
    files.push([join(QA_DIR, 'packs', pack, 'data.json'), readFileSync(join(src, 'data.json'), 'utf8')]);
  }

  const result: InitResult = { written: [], kept: [] };
  for (const [rel, body] of files) {
    const abs = join(o.cwd, rel);
    if (existsSync(abs) && !o.force) {
      result.kept.push(relative(o.cwd, abs));
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
    result.written.push(relative(o.cwd, abs));
  }
  return result;
}
