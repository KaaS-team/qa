/**
 * Generates src/contracts/<name>.ts from schemas/<name>.json, so the schema is the only source.
 * `--check` fails when a generated file is stale. Supports the subset the schemas use:
 * object, array, enum, const, $ref to $defs, and the scalar types.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Schema = {
  title?: string;
  description?: string;
  type?: string;
  const?: unknown;
  enum?: unknown[];
  $ref?: string;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  $defs?: Record<string, Schema>;
};

const root = new URL('..', import.meta.url).pathname;
const schemaDir = join(root, 'schemas');
const outDir = join(root, 'src', 'contracts');

function doc(s: Schema, pad: string): string {
  return s.description ? `${pad}/** ${s.description} */\n` : '';
}

function ts(s: Schema, pad: string): string {
  if (s.$ref) return s.$ref.replace('#/$defs/', '');
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (s.type === 'array') return `Array<${ts(s.items ?? {}, pad)}>`;
  if (s.type === 'integer' || s.type === 'number') return 'number';
  if (s.type === 'string' || s.type === 'boolean') return s.type;
  if (s.type === 'object') {
    const req = new Set(s.required ?? []);
    const inner = pad + '  ';
    const fields = Object.entries(s.properties ?? {}).map(
      ([k, v]) => `${doc(v, inner)}${inner}${k}${req.has(k) ? '' : '?'}: ${ts(v, inner)};`,
    );
    return `{\n${fields.join('\n')}\n${pad}}`;
  }
  throw new Error(`gen-contracts: unsupported schema node ${JSON.stringify(s)}`);
}

export function generate(file: string): string {
  const s = JSON.parse(readFileSync(join(schemaDir, file), 'utf8')) as Schema;
  if (!s.title) throw new Error(`${file}: needs a title, it names the type`);
  const parts = [`// Generated from schemas/${file} by scripts/gen-contracts.ts. Do not edit.\n`];
  parts.push(`${doc(s, '')}export type ${s.title} = ${ts(s, '')};\n`);
  for (const [name, def] of Object.entries(s.$defs ?? {})) {
    parts.push(`${doc(def, '')}export type ${name} = ${ts(def, '')};\n`);
  }
  return parts.join('\n');
}

export function schemaFiles(): string[] {
  return readdirSync(schemaDir).filter((f) => /^[a-z]+\.v\d+\.json$/.test(f)).sort();
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const stale: string[] = [];
  for (const file of schemaFiles()) {
    const out = join(outDir, file.replace(/\.json$/, '.ts'));
    const next = generate(file);
    let current = '';
    try {
      current = readFileSync(out, 'utf8');
    } catch {
      current = '';
    }
    if (current === next) continue;
    if (check) stale.push(out);
    else writeFileSync(out, next);
  }
  if (stale.length) {
    console.error(`contracts stale, run npm run contracts:\n${stale.join('\n')}`);
    process.exit(1);
  }
  console.log(`contracts: ${schemaFiles().length} schema(s) ${check ? 'current' : 'written'}`);
}
