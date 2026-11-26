/**
 * Five-field cron in UTC: minute, hour, day of month, month, day of week. Supports *, numbers, lists,
 * ranges and steps, which is what the schedule form writes. Used for the next run and the plain
 * English line beside each schedule.
 */

export interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
];

function parseField(text: string, [lo, hi]: [number, number], dow: boolean): Set<number> | undefined {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return undefined;
    let a = lo;
    let b = hi;
    if (m[1] !== '*') {
      a = Number(m[2]);
      b = m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? hi : a;
    }
    const step = m[4] !== undefined ? Number(m[4]) : 1;
    const top = dow ? 7 : hi;
    if (a < lo || b > top || a > b || step < 1) return undefined;
    for (let v = a; v <= b; v += step) out.add(dow && v === 7 ? 0 : v);
  }
  return out;
}

export function parseCron(expr: string): Cron | undefined {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return undefined;
  const sets = parts.map((p, i) => parseField(p, RANGES[i] as [number, number], i === 4));
  if (sets.some((s) => !s)) return undefined;
  const [minute, hour, dom, month, dow] = sets as Set<number>[];
  return { minute: minute!, hour: hour!, dom: dom!, month: month!, dow: dow!, domAny: parts[2] === '*', dowAny: parts[4] === '*' };
}

function dayMatches(c: Cron, d: Date): boolean {
  const dom = c.dom.has(d.getUTCDate());
  const dow = c.dow.has(d.getUTCDay());
  // Standard cron: when both day fields are restricted, either one matching is enough.
  if (!c.domAny && !c.dowAny) return dom || dow;
  return dom && dow;
}

/** The next minute after `from` that the cron matches, within about a year, in UTC. */
export function nextRun(expr: string, from: Date): Date | undefined {
  const c = parseCron(expr);
  if (!c) return undefined;
  const d = new Date(from.getTime());
  d.setUTCSeconds(0, 0);
  d.setUTCMinutes(d.getUTCMinutes() + 1);
  const limit = from.getTime() + 366 * 24 * 3600e3;
  while (d.getTime() <= limit) {
    if (!c.month.has(d.getUTCMonth() + 1)) {
      d.setUTCMonth(d.getUTCMonth() + 1, 1);
      d.setUTCHours(0, 0);
      continue;
    }
    if (!dayMatches(c, d)) {
      d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(0, 0);
      continue;
    }
    if (!c.hour.has(d.getUTCHours())) {
      d.setUTCHours(d.getUTCHours() + 1, 0);
      continue;
    }
    if (!c.minute.has(d.getUTCMinutes())) {
      d.setUTCMinutes(d.getUTCMinutes() + 1);
      continue;
    }
    return d;
  }
  return undefined;
}

/** The next `n` runs. */
export function nextRuns(expr: string, from: Date, n: number): Date[] {
  const out: Date[] = [];
  let at = from;
  for (let i = 0; i < n; i++) {
    const next = nextRun(expr, at);
    if (!next) break;
    out.push(next);
    at = next;
  }
  return out;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number) => String(n).padStart(2, '0');

/** Plain English for the shapes the form writes; anything else reads as "Custom". */
export function describeCron(expr: string): string {
  const p = expr.trim().split(/\s+/);
  if (p.length !== 5 || !parseCron(expr)) return 'Not a valid schedule';
  const [mi, h, dom, mo, dow] = p as [string, string, string, string, string];
  const every = /^\*\/(\d+)$/;
  const num = /^\d+$/;
  if (every.test(mi) && h === '*' && dom === '*' && mo === '*' && dow === '*') return `Every ${every.exec(mi)?.[1]} minutes`;
  if (num.test(mi) && h === '*' && dom === '*' && mo === '*' && dow === '*') return mi === '0' ? 'Every hour' : `Every hour at ${pad(Number(mi))} past`;
  if (num.test(mi) && every.test(h) && dom === '*' && mo === '*' && dow === '*') return `Every ${every.exec(h)?.[1]} hours`;
  if (num.test(mi) && num.test(h) && dom === '*' && mo === '*') {
    const at = `${pad(Number(h))}:${pad(Number(mi))}`;
    if (dow === '*') return `Every day at ${at}`;
    if (dow === '1-5') return `Weekdays at ${at}`;
    if (num.test(dow)) return `Every ${DAYS[Number(dow) % 7]} at ${at}`;
  }
  return 'Custom';
}
