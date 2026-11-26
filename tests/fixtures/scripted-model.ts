/** A rule-based ModelClient for tests: picks refs from the snapshot by role and name, one action per call. */
import type { ModelClient, ModelRequest, ModelResponse } from '../../src/runner/model.ts';

export interface ScriptAction {
  action: string;
  role?: string;
  name?: string;
  [k: string]: unknown;
}

export class ScriptedModelClient implements ModelClient {
  readonly id = 'scripted';
  /** prompt to reply, so a RecordedModelClient can replay the same run. */
  readonly recording: Record<string, string> = {};
  private readonly script: Record<string, ScriptAction[]>;

  constructor(script: Record<string, ScriptAction[]>) {
    this.script = script;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const item = /^Current (?:step|expectation): (.*)$/m.exec(request.prompt)?.[1] ?? '';
    const done = /^Actions already done for this \w+: (.*)$/m.exec(request.prompt)?.[1] ?? 'none';
    const n = done === 'none' ? 0 : done.split('; ').length;
    const next = this.script[item]?.[n];
    let reply: Record<string, unknown> = { action: 'done' };
    if (next) {
      const { role, name, ...rest } = next;
      reply = { ...rest };
      if (role !== undefined) {
        const m = new RegExp(`^- ${role} "${name ?? ''}" \\[ref=(e\\d+)\\]`, 'm').exec(request.prompt);
        if (!m) throw new Error(`ScriptedModelClient: no ${role} "${name}" in snapshot for "${item}"`);
        reply.ref = m[1];
      }
    }
    const text = JSON.stringify(reply);
    this.recording[request.prompt] = text;
    return { text };
  }
}

export const contactScript: Record<string, ScriptAction[]> = {
  'Open the home page': [{ action: 'goto', path: '/' }],
  'Go to the contact page': [{ action: 'click', role: 'link', name: 'Contact us' }],
  'Enter "Ada" as the name': [{ action: 'fill', role: 'textbox', name: 'Your name', value: 'Ada' }],
  'Tick the subscribe box': [{ action: 'check', role: 'checkbox', name: 'Subscribe to news' }],
  'Send the message': [{ action: 'click', role: 'button', name: 'Send' }],
  'A thank you message greets Ada': [{ action: 'expect_text', role: 'status', name: 'Thanks, Ada', text: 'Thanks, Ada' }],
};
