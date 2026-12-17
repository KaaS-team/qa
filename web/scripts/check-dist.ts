/**
 * Checks the built site against its CSP: every page carries the policy, and no page holds inline CSS or inline
 * script, which style-src 'self' and script-src 'self' would block. Run after `astro build` (npm run check).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function problems(html: string): string[] {
  const out: string[] = [];
  if (!/<meta http-equiv="Content-Security-Policy" content="[^"]*default-src 'none'/.test(html)) out.push('no CSP meta with default-src none');
  if (/<style[\s>]/i.test(html)) out.push('an inline <style> block');
  if (/\sstyle\s*=/i.test(html)) out.push('an inline style attribute');
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) if (!/\ssrc=/.test(m[1] ?? '')) out.push('an inline <script>');
  if (/\son[a-z]+\s*=/i.test(html.replace(/<script\b[\s\S]*?<\/script>/gi, ''))) out.push('an inline event handler');
  return out;
}

function pages(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.html')).map((f) => join(dir, f));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  const files = pages(dist);
  let bad = 0;
  for (const f of files) {
    for (const p of problems(readFileSync(f, 'utf8'))) {
      console.error(`${relative(dist, f)}: ${p}`);
      bad++;
    }
  }
  if (files.length === 0) console.error('dist/ has no pages; run astro build first');
  if (bad || files.length === 0) process.exit(1);
  console.log(`check-dist: ${files.length} pages, CSP present, no inline style or script`);
}
