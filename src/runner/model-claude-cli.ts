/** ModelClient over `claude -p`, using the local Claude Code login. Owned by Q1. */
import { spawn } from 'node:child_process';
import type { ModelClient, ModelRequest, ModelResponse } from './model.ts';

export class ClaudeCliModelClient implements ModelClient {
  readonly id = 'claude-cli';
  private readonly command: string;
  constructor(command = 'claude') {
    this.command = command;
  }

  complete(request: ModelRequest): Promise<ModelResponse> {
    const args = ['-p', ...(request.system ? ['--append-system-prompt', request.system] : [])];
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, args, { stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      child.on('error', () => reject(new Error('Claude Code is not installed or not logged in. Run `claude` once to log in.')));
      child.on('close', (code) =>
        code === 0 ? resolve({ text: out }) : reject(new Error('Claude Code did not answer. Check that you are logged in.')),
      );
      child.stdin.end(request.prompt);
    });
  }
}
