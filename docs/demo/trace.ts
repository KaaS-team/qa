/**
 * Proves tracing end to end against a live Langfuse. A recorded model, wrapped by withTracing, answers three calls.
 * The script then reads the trace back from /api/public/traces/<traceIdFor(runId)> and fails unless it holds one
 * observation per model call. No model is paid for. Key values are read from files and never printed.
 * Run: node docs/demo/trace.ts --host http://localhost:3000 --public-key-file <file> --secret-key-file <file>
 */
import { mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { TracingModelClient, traceIdFor, withTracing } from '../../src/observe/index.ts';
import { RecordedModelClient } from '../../test/fakes/recorded-model.ts';

const { values } = parseArgs({
  options: { host: { type: 'string' }, 'public-key-file': { type: 'string' }, 'secret-key-file': { type: 'string' }, calls: { type: 'string' }, 'wait-s': { type: 'string' } },
});
const host = values.host;
const publicKeyFile = values['public-key-file'];
const secretKeyFile = values['secret-key-file'];
if (!host || !publicKeyFile || !secretKeyFile) {
  console.error('usage: node docs/demo/trace.ts --host <url> --public-key-file <file> --secret-key-file <file> [--calls 3] [--wait-s 90]');
  process.exit(2);
}
const calls = Number(values.calls ?? 3);
const waitMs = Number(values['wait-s'] ?? 90) * 1000;

const cwd = process.cwd();
mkdirSync(cwd, { recursive: true });
const prompts = Array.from({ length: calls }, (_, i) => `demo prompt ${i + 1}`);
const inner = new RecordedModelClient(Object.fromEntries(prompts.map((p) => [p, `recorded reply to ${p}`])));
const model = withTracing(inner, { langfuse: { host, publicKeyFile, secretKeyFile } }, cwd);
if (!(model instanceof TracingModelClient)) {
  console.error('tracing is off: the host or a key file is missing or unreadable');
  process.exit(1);
}
const runId = `demo-trace-${Date.now()}`;
const traceId = model.setContext({ runId, testId: 'demo' });
if (traceId !== traceIdFor(runId)) throw new Error('trace id mismatch');
for (const p of prompts) await model.complete({ prompt: p });
if (model.exportErrors.length) {
  console.error(`export failed: ${model.exportErrors.join('; ')}`);
  process.exit(1);
}

const auth = 'Basic ' + Buffer.from(`${readFileSync(resolve(cwd, publicKeyFile), 'utf8').trim()}:${readFileSync(resolve(cwd, secretKeyFile), 'utf8').trim()}`).toString('base64');
const deadline = Date.now() + waitMs;
let seen = -1;
let last = 'no response';
while (Date.now() < deadline) {
  const res = await fetch(`${host}/api/public/traces/${traceId}`, { headers: { authorization: auth } }).catch(() => undefined);
  if (res) last = `HTTP ${res.status}`;
  if (res?.ok) {
    const trace = (await res.json()) as { observations?: unknown[] };
    seen = Array.isArray(trace.observations) ? trace.observations.length : 0;
    if (seen >= calls) break;
  }
  await new Promise((r) => setTimeout(r, 3000));
}
if (seen !== calls) {
  console.error(`trace ${traceId}: expected ${calls} observations, found ${seen} (last read: ${last})`);
  // Show which trace ids Langfuse did store, so an id encoding mismatch is visible in the log.
  const list = await fetch(`${host}/api/public/traces?limit=5`, { headers: { authorization: auth } }).catch(() => undefined);
  const ids = list?.ok ? ((await list.json()) as { data?: { id: string; name?: string }[] }).data?.map((t) => `${t.id} ${t.name ?? ''}`.trim()) : undefined;
  console.error(`traces stored: ${ids ? ids.join(', ') || 'none' : `list failed (${list ? `HTTP ${list.status}` : 'no response'})`}`);
  process.exit(1);
}
console.log(`trace ${traceId}: ${seen} observations for ${calls} model calls`);
