/** Redaction rules and the scrubbers for text, JSON, network bodies, console and trace lines. */

export interface PatternRule {
  name: string;
  /** Regular expression source. Matches are replaced with `[REDACTED:<name>]`. */
  regex: string;
  flags?: string;
}

export interface RedactRules {
  /** CSS selectors whose boxes are masked in screenshots. */
  selectors: string[];
  /** Extra patterns on top of the built in email, card, ssn and token detectors. */
  patterns: PatternRule[];
  /** JSON keys and header names whose values are always replaced. Compared in lower case. */
  keys: string[];
  email: boolean;
  card: boolean;
}

export const defaultRules: RedactRules = {
  selectors: ['input[type=password]', '[data-pii]', '[data-kaas-redact]'],
  patterns: [],
  keys: [
    'password', 'passwd', 'authorization', 'cookie', 'set-cookie', 'x-api-key', 'api_key', 'apikey',
    'token', 'access_token', 'refresh_token', 'secret', 'client_secret', 'card', 'card_number', 'cardnumber',
    'cc', 'cvv', 'cvc', 'ssn', 'iban',
  ],
  email: true,
  card: true,
};

/** Merge a user config object over the defaults. Unknown or malformed input throws a short message. */
export function loadRules(input: unknown): RedactRules {
  if (input === undefined || input === null) return structuredClone(defaultRules);
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('redact rules must be an object');
  const o = input as Record<string, unknown>;
  const known = new Set(['selectors', 'patterns', 'keys', 'email', 'card']);
  for (const k of Object.keys(o)) if (!known.has(k)) throw new Error(`unknown redact rule field: ${k}`);
  const strings = (v: unknown, name: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`redact ${name} must be a list of strings`);
    return v as string[];
  };
  const patterns: PatternRule[] = [];
  if (o.patterns !== undefined) {
    if (!Array.isArray(o.patterns)) throw new Error('redact patterns must be a list');
    for (const p of o.patterns as Record<string, unknown>[]) {
      if (!p || typeof p.name !== 'string' || typeof p.regex !== 'string') throw new Error('each redact pattern needs name and regex');
      try {
        new RegExp(p.regex, typeof p.flags === 'string' ? p.flags : undefined);
      } catch {
        throw new Error(`redact pattern "${p.name}" is not a valid regular expression`);
      }
      patterns.push({ name: p.name, regex: p.regex, ...(typeof p.flags === 'string' ? { flags: p.flags } : {}) });
    }
  }
  for (const b of ['email', 'card'] as const) if (o[b] !== undefined && typeof o[b] !== 'boolean') throw new Error(`redact ${b} must be true or false`);
  return {
    selectors: [...defaultRules.selectors, ...strings(o.selectors, 'selectors')],
    patterns,
    keys: [...defaultRules.keys, ...strings(o.keys, 'keys').map((k) => k.toLowerCase())],
    email: o.email !== false,
    card: o.card !== false,
  };
}

/** Luhn check over a digit string. */
export function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return digits.length > 0 && sum % 10 === 0;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const CARD = /(?<![\dA-Za-z])\d(?:[ -]?\d){12,18}(?![\dA-Za-z])/g;
const SSN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
/** Credentials in a URL: `https://user:pass@host`. Runs before the email rule so the password is not read as an address. */
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi;
/** Secrets with a recognisable shape, whatever key they sit under. */
const TOKEN_SHAPES: [string, RegExp][] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g],
  ['aws-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['api-key', /\b(?:sk|pk|rk)[_-](?:live|test|ant|proj)?[_-]?[A-Za-z0-9_-]{16,}/g],
];
/** `name=value` and `"name": "value"` in free text, URLs and logs, for names that look sensitive. */
const KEY_VALUE = /(["']?)([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|apikey|authorization|credential|session[_-]?id|private[_-]?key)[A-Za-z0-9_.-]*)\1(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&;,"'}\]]+)/gi;

const SENSITIVE_PARTS = ['password', 'passwd', 'secret', 'token', 'apikey', 'authorization', 'cookie', 'credential', 'privatekey', 'sessionid'];

/** True for a key in the list, or one that contains a sensitive word once `-`, `_` and case are ignored (`X-Auth-Token`, `accessToken`). */
export function isSensitiveKey(key: string, keys: ReadonlySet<string>): boolean {
  const lower = key.toLowerCase();
  if (keys.has(lower)) return true;
  const flat = lower.replace(/[-_.\s]/g, '');
  return SENSITIVE_PARTS.some((w) => flat.includes(w));
}

export function redactText(text: string, rules: RedactRules = defaultRules): string {
  // Bearer first: the key=value rule would otherwise swallow the word "Bearer" and leave the token behind.
  let out = text.replace(URL_USERINFO, '$1[REDACTED:credentials]@').replace(BEARER, '$1 [REDACTED:token]');
  for (const [name, re] of TOKEN_SHAPES) out = out.replace(re, `[REDACTED:${name}]`);
  out = out.replace(KEY_VALUE, (m, q: string, k: string, sep: string, v: string) => (v.startsWith('[REDACTED') ? m : `${q}${k}${q}${sep}[REDACTED:key]`));
  if (rules.card) {
    out = out.replace(CARD, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? '[REDACTED:card]' : m;
    });
  }
  if (rules.email) out = out.replace(EMAIL, '[REDACTED:email]');
  out = out.replace(SSN, '[REDACTED:ssn]').replace(BEARER, '$1 [REDACTED:token]');
  for (const p of rules.patterns) out = out.replace(new RegExp(p.regex, p.flags?.includes('g') ? p.flags : `${p.flags ?? ''}g`), `[REDACTED:${p.name}]`);
  return out;
}

/** Walk any JSON value. Sensitive keys lose their value, every other string is scrubbed. */
export function redactJson(value: unknown, rules: RedactRules = defaultRules): unknown {
  const keys = new Set(rules.keys);
  const walk = (v: unknown, key?: string): unknown => {
    if (key !== undefined && isSensitiveKey(key, keys) && v !== null && v !== undefined && v !== '') return '[REDACTED:key]';
    if (typeof v === 'string') return redactText(v, rules);
    // Bare numbers can be card numbers or SSNs; scrub them as text when they look like one.
    if (typeof v === 'number') {
      const t = redactText(String(v), rules);
      return t === String(v) ? v : t;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      // HAR style `{ name: 'Authorization', value: '...' }` pairs: the name decides, not the key `value`.
      const pair = v as Record<string, unknown>;
      if (typeof pair.name === 'string' && 'value' in pair && isSensitiveKey(pair.name, keys) && pair.value !== '' && pair.value != null) {
        return { ...(walk({ ...pair, value: undefined }) as object), value: '[REDACTED:key]' };
      }
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[redactText(k, rules)] = walk(x, k);
      return out;
    }
    return v;
  };
  return walk(value);
}

/** Scrub a request or response body by content type. Unknown types are scrubbed as text. */
export function redactBody(body: string, contentType = '', rules: RedactRules = defaultRules): string {
  const ct = contentType.toLowerCase();
  if (ct.includes('json') || /^\s*[{[]/.test(body)) {
    try {
      return JSON.stringify(redactJson(JSON.parse(body), rules));
    } catch {
      /* fall through to text */
    }
  }
  if (ct.includes('x-www-form-urlencoded')) {
    const keys = new Set(rules.keys);
    return body
      .split('&')
      .map((pair) => {
        const i = pair.indexOf('=');
        if (i < 0) return redactText(pair, rules);
        const name = decodeURIComponent(pair.slice(0, i).replace(/\+/g, ' '));
        if (isSensitiveKey(name, keys)) return `${pair.slice(0, i)}=%5BREDACTED%3Akey%5D`;
        let val = pair.slice(i + 1);
        try {
          val = decodeURIComponent(val.replace(/\+/g, ' '));
        } catch {
          /* keep raw */
        }
        return `${pair.slice(0, i)}=${encodeURIComponent(redactText(val, rules))}`;
      })
      .join('&');
  }
  return redactText(body, rules);
}

export function redactConsole<T extends { text: string }>(entries: T[], rules: RedactRules = defaultRules): T[] {
  return entries.map((e) => ({ ...e, text: redactText(e.text, rules) }));
}

/** Scrub newline delimited JSON, the form of Playwright trace event files. A bad line is scrubbed as text. */
export function redactNdjson(text: string, rules: RedactRules = defaultRules): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.trim()) return line;
      try {
        return JSON.stringify(redactJson(JSON.parse(line), rules));
      } catch {
        return redactText(line, rules);
      }
    })
    .join('\n');
}
