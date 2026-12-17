// Astro scopes a component's <style> to the markup it renders, so a class that a page script sets on a node it
// creates in the browser never gets those rules. The Tests page shipped that way: its suggested cards drew with no
// padding and title and body ran together. Every class a script under web/src/components sets must be styled
// somewhere global: a .css file, a <style is:global> block, or a :global(...) selector.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const src = join(import.meta.dirname, '../web/src');
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).map((f) => join(src, f));

/** Every literal class token a script sets: el(tag, 'a b'), className = 'a', classList.add('a'). Template parts are skipped. */
export function scriptClasses(code: string): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    for (const c of s.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) if (/^[a-z][a-z0-9-]*[a-z0-9]$|^[a-z]$/i.test(c)) out.add(c);
  };
  for (const m of code.matchAll(/\bel\(\s*'[a-z0-9]+'\s*,\s*(['`])([^'`]*)\1/g)) add(m[2]!);
  for (const m of code.matchAll(/\.className\s*=\s*(['`])([^'`]*)\1/g)) add(m[2]!);
  for (const m of code.matchAll(/classList\.(?:add|toggle)\(\s*'([^']+)'/g)) add(m[1]!);
  return [...out];
}

/** The CSS a component's own markup gets only: its scoped <style> blocks, minus any :global(...) parts. */
export function scopedCss(astro: string): string {
  return [...astro.matchAll(/<style([^>]*)>([\s\S]*?)<\/style>/g)]
    .filter((m) => !m[1]!.includes('is:global'))
    .map((m) => m[2]!.replace(/:global\([^)]*\)/g, ''))
    .join('\n');
}

export function globalCss(texts: { path: string; text: string }[]): string {
  return texts
    .map(({ path, text }) => {
      if (path.endsWith('.css')) return text;
      const blocks = [...text.matchAll(/<style([^>]*)>([\s\S]*?)<\/style>/g)];
      return blocks.map((m) => (m[1]!.includes('is:global') ? m[2]! : [...m[2]!.matchAll(/:global\(([^)]*)\)/g)].map((g) => g[1]).join('\n'))).join('\n');
    })
    .join('\n');
}

const has = (css: string, cls: string) => new RegExp(`\\.${cls.replace(/[-]/g, '\\-')}(?![\\w-])`).test(css);

test('every class a page script creates is styled globally, never only in a scoped <style>', () => {
  const texts = files.filter((f) => /\.(css|astro)$/.test(f)).map((path) => ({ path, text: readFileSync(path, 'utf8') }));
  const global = globalCss(texts);
  const bad: string[] = [];
  for (const f of files.filter((f) => f.includes('/components/') && f.endsWith('.ts'))) {
    const scoped = texts.filter((t) => t.path.endsWith('.astro') && dirname(t.path) === dirname(f)).map((t) => scopedCss(t.text)).join('\n');
    for (const c of scriptClasses(readFileSync(f, 'utf8'))) if (has(scoped, c) && !has(global, c)) bad.push(`${f.slice(src.length + 1)}: .${c}`);
  }
  assert.deepEqual(bad, [], 'style these with :global(), <style is:global> under a page root, or a .css file');
});

test('the scan sees a scoped-only class', () => {
  const astro = '<div class="tc"></div><style>.card { padding: 10px; } .tc :global(.row) { color: red; }</style>';
  assert.ok(has(scopedCss(astro), 'card'));
  assert.ok(!has(globalCss([{ path: 'a.astro', text: astro }]), 'card'));
  assert.ok(has(globalCss([{ path: 'a.astro', text: astro }]), 'row'));
  assert.deepEqual(scriptClasses("el('button', 'card'); el('li', `msg ${who}`); x.className = 'why';").sort(), ['card', 'msg', 'why']);
});
