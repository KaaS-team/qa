// Test data: named data sets with per-environment overrides, referenced from .qa.md files as {{data.set.key}}.

export type DataValues = Record<string, string>;

export interface TestDataConfig {
  /** Named data sets, for example `signup: { name: "Ada" }`. */
  sets: Record<string, DataValues>;
  /** Per-environment overrides, for example `staging: { signup: { name: "Ada Staging" } }`. */
  environments?: Record<string, Record<string, DataValues>>;
}

/** One data set with the environment's overrides applied on top. */
export function resolveDataSet(cfg: TestDataConfig, name: string, env?: string): DataValues {
  const base = cfg.sets[name];
  if (!base) throw new Error(`Unknown data set "${name}".`);
  const over = env ? cfg.environments?.[env]?.[name] : undefined;
  return { ...base, ...over };
}

const REF = /\{\{\s*data\.([\w-]+)\.([\w-]+)\s*\}\}/g;

/** Replace every {{data.set.key}} in the text. A missing set or key is an error, never a blank. */
export function applyData(text: string, cfg: TestDataConfig, env?: string): string {
  return text.replace(REF, (_all, set: string, key: string) => {
    const value = resolveDataSet(cfg, set, env)[key];
    if (value === undefined) throw new Error(`Data set "${set}" has no key "${key}".`);
    return value;
  });
}

/** Text split at its data references: literal strings and `set.key` references, in order. */
export function splitData(text: string): (string | { ref: string })[] {
  const out: (string | { ref: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(REF)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push({ ref: [m[1], m[2]].join('.') });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Replace every reference with its already resolved value, keyed `set.key`. */
export function fillData(text: string, values: Record<string, string>): string {
  return splitData(text)
    .map((part) => {
      if (typeof part === 'string') return part;
      const value = values[part.ref];
      if (value === undefined) throw new Error(`The test has no data value for ${part.ref}.`);
      return value;
    })
    .join('');
}

/** The autocomplete hints that say an input takes a password or a one-time code. */
export const SECRET_AUTOCOMPLETE = ['current-password', 'new-password', 'one-time-code'];

/** The references whose key the redaction rules name, such as `owner.password`. Their values are secrets. */
export function secretRefs(refs: string[], keys: string[]): Set<string> {
  const secret = new Set(keys.map((k) => k.toLowerCase()));
  return new Set(refs.filter((ref) => secret.has((ref.split('.')[1] ?? '').toLowerCase())));
}

/** The references one step or expectation names: `{{data.set.key}}` in its text, and its `(data: set.key)`. */
export function namedRefs(step: { text: string; data_ref?: string }): Set<string> {
  return new Set([...listDataRefs(step.text), ...(step.data_ref ? [step.data_ref] : [])]);
}

/** The fields of a browser action that may hold a data reference. */
export const REFERENCE_FIELDS = ['path', 'value', 'text', 'contains'] as const;

/**
 * What an action may read. It may only use references its step names, and a secret only as the value of a fill or
 * select. A page can steer the model, so this is checked on what the model or a recording says. True when the action
 * types a secret, so the caller must also hold it to the app under test.
 */
export function typesSecret(action: object, named: ReadonlySet<string>, secrets: ReadonlySet<string>): boolean {
  const a = action as Record<string, unknown>;
  let typed = false;
  for (const field of REFERENCE_FIELDS) {
    const written = a[field];
    if (typeof written !== 'string') continue;
    for (const ref of listDataRefs(written)) {
      if (!named.has(ref)) throw new Error(`This step does not name the data reference ${ref}, so it cannot use it.`);
      if (!secrets.has(ref)) continue;
      if (field !== 'value' || (a.action !== 'fill' && a.action !== 'select')) {
        throw new Error(`The data reference ${ref} is a secret. It can only be filled or selected in a field.`);
      }
      typed = true;
    }
  }
  return typed;
}

/** The data references a .qa.md file uses, as `set.key`. */
export function listDataRefs(text: string): string[] {
  return [...new Set([...text.matchAll(REF)].map((m) => `${m[1]}.${m[2]}`))];
}
