/** A ModelClient that answers from a recording keyed by prompt and fails on anything unrecorded. */
import type { ModelClient, ModelRequest, ModelResponse } from '../../src/runner/model.ts';

export class RecordedModelClient implements ModelClient {
  readonly id = 'recorded';
  readonly calls: ModelRequest[] = [];
  private readonly replies: ReadonlyMap<string, string>;

  constructor(replies: Record<string, string>) {
    this.replies = new Map(Object.entries(replies));
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.calls.push(request);
    const text = this.replies.get(request.prompt);
    if (text === undefined) throw new Error(`RecordedModelClient: no recording for prompt: ${request.prompt}`);
    return { text };
  }
}
