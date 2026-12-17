/**
 * Langfuse tracing over every model call. A decorator around the ModelClient sends one OTLP/HTTP span per call to
 * `<host>/api/public/otel/v1/traces`. Prompts and replies pass through src/redact before export. Tracing is off
 * unless `observe.langfuse` is configured, and an export failure never fails a run. No SDK, no dependency.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultRules, redactText, type RedactRules } from '../redact/index.ts';
import type { ModelClient, ModelRequest, ModelResponse } from '../runner/model.ts';

export interface LangfuseConfig {
  host?: string;
  publicKeyFile?: string;
  secretKeyFile?: string;
}

export interface ObserveConfig {
  langfuse?: LangfuseConfig;
}

export interface TraceContext {
  runId: string;
  testId?: string;
}

/** Langfuse trace ids are 32 hex characters, so the run id maps to one deterministically. */
export function traceIdFor(runId: string): string {
  return createHash('sha256').update(runId).digest('hex').slice(0, 32);
}

type Attr = { key: string; value: { stringValue: string } | { intValue: string } | { doubleValue: number } };
const s = (key: string, value: string): Attr => ({ key, value: { stringValue: value } });
const n = (key: string, value: number): Attr => ({ key, value: { intValue: String(Math.round(value)) } });

export interface TracingOptions {
  host: string;
  publicKey: string;
  secretKey: string;
  rules?: RedactRules;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class TracingModelClient implements ModelClient {
  readonly id: string;
  private readonly inner: ModelClient;
  private readonly o: TracingOptions;
  private ctx: TraceContext = { runId: 'run-unknown' };
  private step = 0;
  /** Export problems, for tests and diagnostics. Never thrown. */
  readonly exportErrors: string[] = [];

  constructor(inner: ModelClient, o: TracingOptions) {
    this.inner = inner;
    this.id = inner.id;
    this.o = o;
  }

  /** Called by the runner: the run id is the trace id, and each test starts its step count again. */
  setContext(ctx: TraceContext): string {
    if (ctx.runId !== this.ctx.runId || ctx.testId !== this.ctx.testId) this.step = 0;
    this.ctx = ctx;
    return traceIdFor(ctx.runId);
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const ctx = this.ctx;
    const step = this.step++;
    const start = Date.now();
    let res: ModelResponse | undefined;
    let failure: unknown;
    try {
      res = await this.inner.complete(request);
    } catch (e) {
      failure = e;
    }
    const end = Date.now();
    await this.export(ctx, step, request, res, failure, start, end);
    if (failure !== undefined) throw failure;
    return res as ModelResponse;
  }

  private async export(ctx: TraceContext, step: number, req: ModelRequest, res: ModelResponse | undefined, failure: unknown, start: number, end: number): Promise<void> {
    try {
      const rules = this.o.rules ?? defaultRules;
      const red = (t: string) => redactText(t, rules);
      const usage = (res as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined)?.usage;
      const attributes: Attr[] = [
        s('kaas.run_id', ctx.runId),
        s('kaas.test_id', ctx.testId ?? ''),
        n('kaas.step', step),
        s('gen_ai.request.model', this.inner.id),
        n('kaas.latency_ms', end - start),
        s('langfuse.observation.type', 'generation'),
        s('langfuse.observation.input', red(JSON.stringify({ system: req.system, prompt: req.prompt }))),
        ...(res ? [s('langfuse.observation.output', red(res.text))] : []),
        ...(typeof usage?.input_tokens === 'number' ? [n('gen_ai.usage.input_tokens', usage.input_tokens)] : []),
        ...(typeof usage?.output_tokens === 'number' ? [n('gen_ai.usage.output_tokens', usage.output_tokens)] : []),
        ...(failure !== undefined ? [s('kaas.error', red(failure instanceof Error ? failure.message : String(failure)))] : []),
      ];
      const body = {
        resourceSpans: [
          {
            resource: { attributes: [s('service.name', 'kaas-qa')] },
            scopeSpans: [
              {
                scope: { name: 'kaas-qa.model' },
                spans: [
                  {
                    traceId: traceIdFor(ctx.runId),
                    spanId: randomBytes(8).toString('hex'),
                    name: `model.complete ${ctx.testId ?? ''} #${step}`.trim(),
                    kind: 3,
                    startTimeUnixNano: (BigInt(start) * 1_000_000n).toString(),
                    endTimeUnixNano: (BigInt(end) * 1_000_000n).toString(),
                    attributes,
                    status: { code: failure !== undefined ? 2 : 1 },
                  },
                ],
              },
            ],
          },
        ],
      };
      const auth = Buffer.from(`${this.o.publicKey}:${this.o.secretKey}`).toString('base64');
      const f = this.o.fetch ?? fetch;
      const r = await f(`${this.o.host.replace(/\/+$/, '')}/api/public/otel/v1/traces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Basic ${auth}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 3000),
      });
      if (!r.ok) this.exportErrors.push(`Langfuse export failed: HTTP ${r.status}`);
    } catch (e) {
      this.exportErrors.push(`Langfuse export failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export function isTracing(m: ModelClient): m is TracingModelClient {
  return m instanceof TracingModelClient;
}

const readKey = (file: string, cwd: string): string | undefined => {
  const p = resolve(cwd, file);
  return existsSync(p) ? readFileSync(p, 'utf8').trim() || undefined : undefined;
};

/** Wraps the model when `observe.langfuse` is complete and its key files are readable. Otherwise returns it as is. */
export function withTracing(model: ModelClient, cfg: ObserveConfig | undefined, cwd: string, rules?: RedactRules): ModelClient {
  try {
    const l = cfg?.langfuse;
    if (!l?.host || !l.publicKeyFile || !l.secretKeyFile) return model;
    const publicKey = readKey(l.publicKeyFile, cwd);
    const secretKey = readKey(l.secretKeyFile, cwd);
    if (!publicKey || !secretKey) return model;
    return new TracingModelClient(model, { host: l.host, publicKey, secretKey, rules });
  } catch {
    return model;
  }
}
