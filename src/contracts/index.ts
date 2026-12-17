/**
 * The contracts every module builds on. Types are generated from schemas/ (npm run contracts);
 * validate() checks a value against the schema at runtime. Change schemas additively only.
 */
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';

export type * from './test.v1.ts';
export type * from './run.v1.ts';
export type * from './evidence.v1.ts';
export type * from './verdict.v1.ts';
export type * from './knowledge.v1.ts';
export type * from './finding.v1.ts';

export const SCHEMA_NAMES = ['test.v1', 'run.v1', 'evidence.v1', 'verdict.v1', 'knowledge.v1', 'finding.v1'] as const;
export type SchemaName = (typeof SCHEMA_NAMES)[number];

const schemaDir = new URL('../../schemas/', import.meta.url);
const ajv = new Ajv2020({ allErrors: true, strict: true });
const cache = new Map<SchemaName, ValidateFunction>();

export function schemaFor(name: SchemaName): object {
  return JSON.parse(readFileSync(new URL(`${name}.json`, schemaDir), 'utf8')) as object;
}

/** Returns an empty list when `value` matches the schema, else one line per error. */
export function validate(name: SchemaName, value: unknown): string[] {
  let fn = cache.get(name);
  if (!fn) {
    fn = ajv.compile(schemaFor(name));
    cache.set(name, fn);
  }
  if (fn(value)) return [];
  return (fn.errors ?? []).map((e: ErrorObject) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`);
}
