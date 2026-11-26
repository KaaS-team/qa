/** Persona and locale matrix: expand axes into cells, map a cell to Playwright context options, run cells in parallel workers. */
import type { CoverageConfig } from './config.ts';

export interface MatrixCell {
  id: string;
  persona: string;
  locale: string;
  textScale: number;
  direction: 'ltr' | 'rtl';
  viewport: { name: string; width: number; height: number };
}

export function expandMatrix(m: CoverageConfig['matrix']): MatrixCell[] {
  const cells: MatrixCell[] = [];
  for (const persona of m.personas)
    for (const locale of m.locales)
      for (const textScale of m.textScales)
        for (const direction of m.directions)
          for (const viewport of m.viewports) {
            cells.push({ id: [persona, locale, `x${textScale}`, direction, viewport.name].join('/'), persona, locale, textScale, direction, viewport });
          }
  return cells;
}

/** Options for `browser.newContext()`. */
export function contextOptions(c: MatrixCell): { locale: string; viewport: { width: number; height: number } } {
  return { locale: c.locale, viewport: { width: c.viewport.width, height: c.viewport.height } };
}

/** Runs in the page before load: sets text size and direction for the cell. */
export function initScript(c: MatrixCell): string {
  return `document.addEventListener('DOMContentLoaded', () => { const d = document.documentElement; d.style.fontSize = '${c.textScale * 100}%'; d.dir = '${c.direction}'; });`;
}

export interface CellResult<T> {
  cell: MatrixCell;
  ok: boolean;
  value?: T;
  error?: string;
}

/** Runs the worker over every cell with at most `concurrency` in flight. One failing cell never stops the rest. Results keep cell order. */
export async function runMatrix<T>(cells: MatrixCell[], concurrency: number, worker: (cell: MatrixCell) => Promise<T>): Promise<Array<CellResult<T>>> {
  const results: Array<CellResult<T>> = new Array(cells.length);
  let next = 0;
  async function lane(): Promise<void> {
    while (next < cells.length) {
      const i = next++;
      const cell = cells[i] as MatrixCell;
      try {
        results[i] = { cell, ok: true, value: await worker(cell) };
      } catch (e) {
        results[i] = { cell, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, cells.length)) }, lane));
  return results;
}
