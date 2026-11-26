/** The only way evidence reaches disk: every file is scrubbed by type, and unknown types are refused. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { defaultRules, redactJson, redactNdjson, redactText } from './rules.ts';
import type { RedactRules } from './rules.ts';

const TEXT = new Set(['.txt', '.log', '.md', '.html', '.htm', '.xml', '.js', '.css', '.yml', '.yaml', '.csv', '.har.txt']);
const NDJSON = new Set(['.ndjson', '.jsonl', '.trace', '.network', '.stacks']);
/** Images and video are masked at capture time with maskScreenshotOptions, so they pass through. */
const MEDIA = new Set(['.png', '.jpg', '.jpeg', '.webm']);

/** Write one evidence file under `root`. Returns the absolute path. Throws on an escape or an unscrubbable type. */
export function writeEvidenceFile(root: string, relPath: string, data: string | Uint8Array, rules: RedactRules = defaultRules): string {
  const abs = resolve(root, relPath);
  const rel = relative(resolve(root), abs);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('evidence path escapes the evidence folder');
  const ext = extname(abs).toLowerCase();
  let out: string | Uint8Array;
  if (MEDIA.has(ext)) {
    if (typeof data === 'string') throw new Error(`${rel}: media must be bytes`);
    out = data;
  } else {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    if (ext === '.json' || ext === '.har') {
      try {
        out = JSON.stringify(redactJson(JSON.parse(text), rules), null, 2);
      } catch {
        out = redactText(text, rules);
      }
    } else if (NDJSON.has(ext)) out = redactNdjson(text, rules);
    else if (TEXT.has(ext)) out = redactText(text, rules);
    else throw new Error(`${rel}: cannot scrub "${ext || 'no extension'}" files. Unpack traces to .trace files first.`);
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, out);
  return abs;
}
