/** A one-hunk unified diff, enough for the small edits healing makes. */
export function unifiedDiff(path: string, before: string, after: string, context = 3): string {
  if (before === after) return '';
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const from = Math.max(0, start - context);
  const tailA = Math.min(a.length, endA + context);
  const tailB = Math.min(b.length, endB + context);
  const lead = a.slice(from, start).map((l) => ` ${l}`);
  const trail = a.slice(endA, tailA).map((l) => ` ${l}`);
  const lines = [
    ...lead,
    ...a.slice(start, endA).map((l) => `-${l}`),
    ...b.slice(start, endB).map((l) => `+${l}`),
    ...trail,
  ];
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${from + 1},${tailA - from} +${from + 1},${tailB - from} @@`,
    ...lines,
    '',
  ].join('\n');
}
