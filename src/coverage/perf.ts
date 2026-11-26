/** Performance and console capture: web vitals and console errors per page, checked against config thresholds. */
import type { CoverageConfig } from './config.ts';
import type { Finding } from './findings.ts';

export interface PageMetrics {
  lcpMs?: number;
  cls?: number;
  ttfbMs?: number;
}

export interface ConsoleEntry {
  type: string;
  text: string;
}

/** Runs in the page. Buffered observers return what happened before this call. */
export const VITALS_SCRIPT = `new Promise((resolve) => {
  const out = {};
  const nav = performance.getEntriesByType('navigation')[0];
  if (nav) out.ttfbMs = nav.responseStart;
  let cls = 0;
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { const e = l.getEntries().at(-1); if (e) out.lcpMs = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {}
  setTimeout(() => { out.cls = cls; resolve(out); }, 100);
})`;

/** The slice of a Playwright page needed to record console output. */
export interface ConsolePage {
  on(event: 'console', cb: (m: { type(): string; text(): string }) => void): unknown;
  on(event: 'pageerror', cb: (e: Error) => void): unknown;
  evaluate<T>(fn: string): Promise<T>;
  url(): string;
}

export function collectConsole(page: ConsolePage): ConsoleEntry[] {
  const entries: ConsoleEntry[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') entries.push({ type: 'error', text: m.text() });
  });
  page.on('pageerror', (e) => entries.push({ type: 'pageerror', text: e.message }));
  return entries;
}

export async function collectVitals(page: ConsolePage): Promise<PageMetrics> {
  return page.evaluate<PageMetrics>(VITALS_SCRIPT);
}

export function performanceFindings(pageUrl: string, metrics: PageMetrics, entries: ConsoleEntry[], t: CoverageConfig['performance']): Finding[] {
  const out: Finding[] = [];
  const add = (kind: Finding['kind'], message: string) => out.push({ kind, flow: pageUrl, message, blocking: true });
  if (metrics.lcpMs !== undefined && metrics.lcpMs > t.lcpMs) add('performance', `largest contentful paint ${Math.round(metrics.lcpMs)} ms is over the ${t.lcpMs} ms limit`);
  if (metrics.ttfbMs !== undefined && metrics.ttfbMs > t.ttfbMs) add('performance', `time to first byte ${Math.round(metrics.ttfbMs)} ms is over the ${t.ttfbMs} ms limit`);
  if (metrics.cls !== undefined && metrics.cls > t.cls) add('performance', `layout shift ${metrics.cls.toFixed(3)} is over the ${t.cls} limit`);
  if (entries.length > t.maxConsoleErrors) add('console', `${entries.length} console error${entries.length === 1 ? '' : 's'}, limit ${t.maxConsoleErrors}. First: ${entries[0]?.text.slice(0, 200) ?? ''}`);
  return out;
}
