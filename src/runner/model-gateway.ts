/** ModelClient for any OpenAI-compatible endpoint (LiteLLM, OpenRouter), with routing per step and a spend cap. Owned by A01. */
import type { ModelClient, ModelRequest, ModelResponse } from './model.ts';
import { costOf, type PriceTable, type SpendLedger } from './budget.ts';

export type StepKind = 'plan' | 'act' | 'judge' | 'triage';

/** A model request that also says which kind of step asks. Plain `ModelRequest` callers get the default model. */
export interface StepModelRequest extends ModelRequest {
  step?: StepKind;
}

export type Routes = Partial<Record<StepKind, string>>;

type Fetch = typeof fetch;

export interface GatewayOptions {
  baseUrl: string;
  key: string;
  model: string;
  routes?: Routes;
  prices?: PriceTable;
  budgetUsd?: number;
  ledger?: SpendLedger;
  doFetch?: Fetch;
}

export class GatewayModelClient implements ModelClient {
  readonly id = 'gateway';
  private readonly o: GatewayOptions;

  constructor(options: GatewayOptions) {
    this.o = options;
  }

  async complete(request: StepModelRequest): Promise<ModelResponse> {
    const o = this.o;
    const model = (request.step && o.routes?.[request.step]) || o.model;
    o.ledger?.assertUnderCap(this.id, o.budgetUsd);
    const price = o.prices?.[model];
    if (o.budgetUsd !== undefined && !price) {
      throw new Error(`The model config has a budget but no price for "${model}". Add it under "prices". No model call was made.`);
    }
    const system = [request.system, request.schema ? `Reply with JSON matching this schema: ${JSON.stringify(request.schema)}` : undefined]
      .filter(Boolean)
      .join('\n\n');
    let res: Response;
    try {
      res = await (o.doFetch ?? fetch)(`${o.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.key}` },
        body: JSON.stringify({
          model,
          messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: request.prompt }],
        }),
      });
    } catch {
      throw new Error('The model gateway could not be reached.');
    }
    if (!res.ok) throw new Error(`The model gateway refused the request (HTTP ${res.status}). Check the credential and model name in your config.`);
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const inputTokens = body.usage?.prompt_tokens ?? 0;
    const outputTokens = body.usage?.completion_tokens ?? 0;
    o.ledger?.record({
      provider: this.id,
      model,
      inputTokens,
      outputTokens,
      costUsd: price ? costOf(price, inputTokens, outputTokens) : 0,
    });
    const text = body.choices?.[0]?.message?.content ?? '';
    if (!text) throw new Error('The model gateway sent an empty answer.');
    return { text };
  }
}
