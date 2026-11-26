/**
 * The only way the runner reaches a model. Implementations: `claude -p` under the local
 * Claude Code login (./model-claude-cli.ts) and customer-provided credentials from config
 * (./model-configured.ts). Tests use test/fakes/recorded-model.ts. Code never reads provider env vars.
 */
export interface ModelRequest {
  system?: string;
  prompt: string;
  /** JSON Schema the reply must match, when the caller wants structured output. */
  schema?: Record<string, unknown>;
}

export interface ModelResponse {
  text: string;
}

export interface ModelClient {
  readonly id: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}
