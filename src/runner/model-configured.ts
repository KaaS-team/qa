/** ModelClient over customer-provided credentials named in kaas-qa config, never env vars. Owned by Q1. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ModelClient, ModelRequest, ModelResponse } from './model.ts';

export interface ModelConfig {
  provider?: 'claude-cli' | 'claude-api' | 'bedrock' | 'vertex';
  /** Model to ask for. Required for claude-api. */
  model?: string;
  /** Path to a file holding the Claude API key. Relative paths resolve from the config file's folder. */
  apiKeyFile?: string;
}

type Fetch = typeof fetch;

export class ClaudeApiModelClient implements ModelClient {
  readonly id = 'claude-api';
  private readonly key: string;
  private readonly model: string;
  private readonly doFetch: Fetch;

  constructor(key: string, model: string, doFetch: Fetch = fetch) {
    this.key = key;
    this.model = model;
    this.doFetch = doFetch;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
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
    const body = (await res.json()) as { content?: { type: string; text?: string }[] };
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
      return new ClaudeApiModelClient(key, config.model, doFetch);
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
