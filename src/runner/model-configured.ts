/** ModelClient over customer-provided credentials named in kaas-qa config, never env vars. Owned by Q1. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ModelClient, ModelRequest, ModelResponse } from './model.ts';
import { SpendLedger, costOf, type PriceTable } from './budget.ts';
import { GatewayModelClient, type Routes } from './model-gateway.ts';

export interface ModelConfig {
  provider?: 'claude-cli' | 'claude-api' | 'gateway' | 'bedrock' | 'vertex';
  /** Model to ask for. Required for claude-api. */
  model?: string;
  /** Path to a file holding the Claude API key. Relative paths resolve from the config file's folder. */
  apiKeyFile?: string;
  /** gateway only: base URL of an OpenAI-compatible endpoint, such as https://openrouter.ai/api/v1. */
  baseUrl?: string;
  /** gateway only: the model for each step kind. A step with no route uses "model". */
  routes?: Routes;
  /** Dollars per million tokens, by model id. Needed to count spend when "budgetUsd" is set. */
  prices?: PriceTable;
  /** Spend cap for this provider, in dollars. The next call is refused once it is reached. */
  budgetUsd?: number;
}

type Fetch = typeof fetch;

export class ClaudeApiModelClient implements ModelClient {
  readonly id = 'claude-api';
  private readonly key: string;
  private readonly model: string;
  private readonly doFetch: Fetch;
  private readonly budget?: { ledger: SpendLedger; budgetUsd?: number; prices?: PriceTable };

  constructor(key: string, model: string, doFetch: Fetch = fetch, budget?: ClaudeApiModelClient['budget']) {
    this.key = key;
    this.model = model;
    this.doFetch = doFetch;
    this.budget = budget;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const b = this.budget;
    b?.ledger.assertUnderCap(this.id, b.budgetUsd);
    const price = b?.prices?.[this.model];
    if (b?.budgetUsd !== undefined && !price) {
      throw new Error(`The model config has a budget but no price for "${this.model}". Add it under "prices". No model call was made.`);
    }
    let res: Response;
    try {
      res = await this.doFetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: this.model,
          max_tokens: 1024,
          ...(request.system ? { system: request.system } : {}),
          messages: [{ role: 'user', content: request.prompt }],
        }),
      });
    } catch {
      throw new Error('The model service could not be reached.');
    }
    if (!res.ok) throw new Error(`The model service refused the request (HTTP ${res.status}). Check the credential in your config.`);
    const body = (await res.json()) as { content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    const inTok = body.usage?.input_tokens ?? 0;
    const outTok = body.usage?.output_tokens ?? 0;
    b?.ledger.record({ provider: this.id, model: this.model, inputTokens: inTok, outputTokens: outTok, costUsd: price ? costOf(price, inTok, outTok) : 0 });
    const text = (body.content ?? []).map((c) => (c.type === 'text' ? c.text ?? '' : '')).join('');
    if (!text) throw new Error('The model service sent an empty answer.');
    return { text };
  }
}

export function configuredModelClient(config: ModelConfig, configDir: string, doFetch?: Fetch): ModelClient {
  switch (config.provider) {
    case 'claude-api': {
      const key = config.apiKeyFile ? readKey(resolve(configDir, config.apiKeyFile)) : undefined;
      if (!key) throw new Error('claude-api needs "apiKeyFile" in the model config.');
      if (!config.model) throw new Error('claude-api needs "model" in the model config.');
      return new ClaudeApiModelClient(key, config.model, doFetch, { ledger: new SpendLedger(configDir), budgetUsd: config.budgetUsd, prices: config.prices });
    }
    case 'gateway': {
      if (!config.baseUrl) throw new Error('gateway needs "baseUrl" in the model config.');
      if (!config.model) throw new Error('gateway needs "model" in the model config.');
      if (!config.apiKeyFile) throw new Error('gateway needs "apiKeyFile" in the model config.');
      return new GatewayModelClient({
        baseUrl: config.baseUrl,
        key: readKey(resolve(configDir, config.apiKeyFile)),
        model: config.model,
        routes: config.routes,
        prices: config.prices,
        budgetUsd: config.budgetUsd,
        ledger: new SpendLedger(configDir),
        doFetch,
      });
    }
    case 'bedrock':
      throw new Error('Bedrock is not supported yet. Use provider "claude-api" or "claude-cli".');
    case 'vertex':
      throw new Error('Vertex is not supported yet. Use provider "claude-api" or "claude-cli".');
    default:
      throw new Error(`Unknown model provider "${String(config.provider)}".`);
  }
}

function readKey(path: string): string {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    throw new Error('The API key file in the model config could not be read.');
  }
}
