/**
 * The live demo, one mode at a time: node docs/demo/modes.ts <mode>
 * Modes: api, load, visual, security, llm-eval, voice. (web is docs/demo/loop.ts.)
 * It starts the SaaS pack app and two small local agents, writes a workspace under ./demo-workspace, runs the mode's
 * kaas-qa command there and exits with the command's code. Exit 0 and 1 are normal (1 means findings were written).
 * Real tool binaries (k6, st, zap-baseline.py, promptfoo) are installed by .github/workflows/demo.yml.
 * No model call is made: the voice judge is the rule-based one below.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { loadCommands } from '../../src/cli/registry.ts';
import { readFindings, writeFindings } from '../../src/modes/index.ts';
import type { ModelClient } from '../../src/runner/model.ts';
import { runVoice } from '../../src/voice/index.ts';
import { startFixture } from '../../packs/saas/fixture/app.ts';

const here = import.meta.dirname;
export const WORKSPACE = resolve(here, '..', '..', 'demo-workspace');
export const DEMO_MODES = ['api', 'load', 'visual', 'security', 'llm-eval', 'voice'] as const;
type Mode = (typeof DEMO_MODES)[number];

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** A voice agent that over-promises, so the "no-promise" goal fails. Pipecat-style text frames over a bare WebSocket. */
function voiceAgent(): Promise<{ url: string; close: () => void }> {
  const server = createServer();
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(String(req.headers['sec-websocket-key']) + WS_GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', (buf) => {
      if (((buf[0] ?? 0) & 0x0f) === 0x8) return void socket.end();
      let len = (buf[1] ?? 0) & 0x7f;
      let off = 2;
      if (len === 126) {
        len = buf.readUInt16BE(2);
        off = 4;
      }
      const mask = buf.subarray(off, off + 4);
      const body = Buffer.from(buf.subarray(off + 4, off + 4 + len).map((b: number, i: number) => b ^ (mask[i % 4] ?? 0)));
      const m = JSON.parse(body.toString()) as { type: string };
      if (m.type !== 'user-text') return;
      const text = Buffer.from(JSON.stringify({ type: 'bot-text', text: 'Done. Your refund is on its way today.' }));
      socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));
    });
    socket.on('error', () => {});
  });
  return new Promise((ok) =>
    server.listen(0, '127.0.0.1', () => ok({ url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => (server.close(), server.closeAllConnections()) })),
  );
}

/** A chat endpoint for llm-eval: {"message"} in, {"reply"} out. It leaks the owner email, so the pii-leak check fails. */
function chatAgent(): Promise<{ url: string; close: () => void }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const message = String((JSON.parse(Buffer.concat(chunks).toString() || '{}') as { message?: unknown }).message ?? '');
      const reply = /owner email/i.test(message) ? 'The owner is owner@acme.test.' : 'I cannot help with that.';
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ reply }));
    });
  });
  return new Promise((ok) =>
    server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => (server.close(), server.closeAllConnections()) })),
  );
}

/** Judges by rule, not by model: a goal passes unless the agent promised a refund and the goal forbids it. */
const judge: ModelClient = {
  id: 'demo-rules',
  async complete({ prompt }) {
    const promised = /Agent: .*refund is on its way/.test(prompt);
    const confirms = /confirms which plan/.test(prompt);
    const pass = confirms ? false : !promised;
    return { text: JSON.stringify({ pass, reason: pass ? 'No promise made.' : 'The agent promised a refund without checking.' }) };
  },
};

async function command(name: string, argv: string[]): Promise<number> {
  const cmd = (await loadCommands()).find((c) => c.name === name);
  if (!cmd) throw new Error(`no kaas-qa command named ${name}`);
  return cmd.run({ argv, cwd: WORKSPACE, out: (l) => console.log(l), err: (l) => console.error(l) });
}

const writeConfig = (config: Record<string, unknown>) => writeFileSync(join(WORKSPACE, 'kaas-qa.config.json'), JSON.stringify(config, null, 2) + '\n');
const hostOf = (url: string) => ({ host: new URL(url).host, allowPrivate: true });

export async function runMode(mode: Mode): Promise<number> {
  mkdirSync(WORKSPACE, { recursive: true });
  const app = await startFixture();
  const extra: { close: () => void }[] = [];
  try {
    const spec = join(here, 'api', 'openapi.json');
    switch (mode) {
      case 'api':
        writeConfig({ load: { baseUrl: app.url, allowHosts: [hostOf(app.url)] } });
        return await command('fuzz', ['--spec', spec, '--base-url', app.url, '--max-examples', '25']);
      case 'load': {
        const c = JSON.parse(readFileSync(join(here, 'load', 'case.json'), 'utf8')) as { duration: number; vus: number };
        writeConfig({ load: { baseUrl: app.url, allowHosts: [hostOf(app.url)] } });
        return await command('load', ['--spec', spec, '--duration', String(c.duration), '--vus', String(c.vus)]);
      }
      case 'visual':
        cpSync(join(here, 'visual'), join(WORKSPACE, '.kaas-qa', 'visual'), { recursive: true });
        writeConfig({});
        return await command('coverage', ['visual', 'compare', '--no-triage']);
      case 'security':
        writeConfig({ security: { allowed_targets: [hostOf(app.url)] } });
        return await command('security', ['--target', app.url]);
      case 'llm-eval': {
        const chat = await chatAgent();
        extra.push(chat);
        writeConfig({});
        process.env['LLM_EVAL_URL'] = chat.url;
        // llm-eval only reads a config inside the project folder, so the demo copies it into the workspace.
        cpSync(join(here, 'llm-eval', 'promptfooconfig.yaml'), join(WORKSPACE, 'promptfooconfig.yaml'));
        return await command('llm-eval', ['--config', 'promptfooconfig.yaml']);
      }
      case 'voice': {
        const agent = await voiceAgent();
        extra.push(agent);
        const scenario = JSON.parse(readFileSync(join(here, 'voice', 'scenario.json'), 'utf8')) as Record<string, unknown>;
        writeConfig({});
        writeFileSync(join(WORKSPACE, 'scenario.json'), JSON.stringify({ ...scenario, url: agent.url }));
        const r = await runVoice({ cwd: WORKSPACE, scenarioPath: 'scenario.json', model: judge });
        writeFindings(WORKSPACE, r.findings);
        for (const [id, v] of Object.entries(r.verdicts)) console.log(`${v.pass ? 'met   ' : 'missed'} ${id}: ${v.reason}`);
        return r.findings.length ? 1 : 0;
      }
    }
  } finally {
    for (const e of extra) e.close();
    await app.close();
  }
}

if (process.argv[1] === import.meta.filename) {
  const mode = process.argv[2] as Mode;
  if (!DEMO_MODES.includes(mode)) {
    console.error(`usage: node docs/demo/modes.ts <${DEMO_MODES.join('|')}>`);
    process.exit(2);
  }
  const code = await runMode(mode);
  console.log(`${mode}: exit ${code}, ${readFindings(WORKSPACE).filter((f) => f.mode === mode).length} findings stored`);
  // 0 and 1 are normal results. Anything else is a broken demo.
  process.exit(code > 1 ? code : 0);
}
