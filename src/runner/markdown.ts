/** Parses a `*.qa.md` file into a test.v1 value. */
import { basename } from 'node:path';
import { validate, type TestV1 } from '../contracts/index.ts';

const SECTIONS: Record<string, 'preconditions' | 'steps' | 'expectations'> = {
  preconditions: 'preconditions',
  steps: 'steps',
  expectations: 'expectations',
  expect: 'expectations',
};

const itemText = (line: string): string | undefined => /^\s*(?:[-*]|\d+[.)])\s+(.+?)\s*$/.exec(line)?.[1];

export function parseQaMarkdown(source: string, path: string): TestV1 {
  const meta: Record<string, string> = {};
  let body = source.replace(/\r\n/g, '\n');
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(body);
  if (front) {
    body = body.slice(front[0].length);
    for (const line of (front[1] ?? '').split('\n')) {
      const m = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
      if (m) meta[m[1] as string] = (m[2] as string).replace(/^["']|["']$/g, '');
    }
  }
  let title = '';
  let section: 'preconditions' | 'steps' | 'expectations' | undefined;
  const lists = { preconditions: [] as string[], steps: [] as { text: string; data_ref?: string }[], expectations: [] as string[] };
  const dataRefs: string[] = [];
  for (const line of body.split('\n')) {
    const h1 = /^#\s+(.+?)\s*$/.exec(line);
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h1 && !title) title = h1[1] as string;
    else if (h2) section = SECTIONS[(h2[1] as string).toLowerCase()];
    else if (section) {
      const text = itemText(line);
      if (!text) continue;
      if (section === 'steps') {
        const m = /^(.*?)\s*\(data:\s*([\w.-]+)\)$/.exec(text);
        if (m) {
          lists.steps.push({ text: m[1] as string, data_ref: m[2] as string });
          if (!dataRefs.includes(m[2] as string)) dataRefs.push(m[2] as string);
        } else lists.steps.push({ text });
      } else lists[section].push(text);
    }
  }
  const id = meta.id ?? basename(path).replace(/\.qa\.md$|\.md$/, '');
  const test: TestV1 = {
    schema: 'test.v1',
    id,
    title,
    flow: meta.flow ?? id,
    source: path,
    preconditions: lists.preconditions,
    steps: lists.steps,
    expectations: lists.expectations,
    tags: (meta.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean),
    data_refs: dataRefs,
    ...(meta.persona ? { persona: meta.persona } : {}),
    ...(meta.locale ? { locale: meta.locale } : {}),
  };
  const errors = validate('test.v1', test);
  if (errors.length > 0) throw new Error(`${path}: not a valid test: ${errors.join('; ')}`);
  return test;
}
