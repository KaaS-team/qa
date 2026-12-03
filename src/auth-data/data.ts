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

/** The data references a .qa.md file uses, as `set.key`. */
export function listDataRefs(text: string): string[] {
  return [...new Set([...text.matchAll(REF)].map((m) => `${m[1]}.${m[2]}`))];
}
