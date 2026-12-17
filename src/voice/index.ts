/**
 * Voice agent testing (experimental). A scripted caller talks to a voice agent over a Pipecat-compatible WebSocket
 * (JSON text frames), the transcript is recorded, and a judge model scores each scenario goal. A failed goal is a
 * finding.v1 (mode voice). The transcript is scrubbed before it is stored.
 *
 * Wire format: the caller sends `{"type":"user-text","text":"..."}`. The agent answers with frames that carry
 * `text` and a `type` of `bot-text`, `bot-transcript` or `transcript`; other frames are ignored.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { FindingV1 } from '../contracts/index.ts';
import { writeFindings } from '../modes/index.ts';
import { redactText } from '../redact/index.ts';
import type { ModelClient } from '../runner/model.ts';

const SAFE = /[^A-Za-z0-9._-]+/g;

export interface Goal {
  id: string;
  description: string;
  severity?: FindingV1['severity'];
}
export interface Scenario {
  name: string;
  /** ws:// or wss:// endpoint of the voice agent. */
  url: string;
  /** What the caller says, in order. */
  say: string[];
  goals: Goal[];
  /** Quiet time after which the agent is taken to be done with its turn. Default 1500. */
  idle_ms?: number;
  /** Longest wait for the first agent frame in a turn. Default 10000. */
  turn_timeout_ms?: number;
}
export interface Turn {
  speaker: 'caller' | 'agent';
  text: string;
}
export interface Verdict {
  pass: boolean;
  reason: string;
}

export function parseScenario(raw: string): Scenario {
  let s: Partial<Scenario>;
  try {
    s = JSON.parse(raw) as Partial<Scenario>;
  } catch {
    throw new Error('scenario file is not valid JSON');
  }
  if (!s || typeof s.name !== 'string' || !s.name) throw new Error('scenario needs a "name"');
  if (typeof s.url !== 'string' || !/^wss?:\/\//.test(s.url)) throw new Error('scenario "url" must start with ws:// or wss://');
  if (!Array.isArray(s.say) || s.say.length === 0 || s.say.some((x) => typeof x !== 'string' || !x)) throw new Error('scenario "say" must be a non-empty list of strings');
  if (!Array.isArray(s.goals) || s.goals.length === 0) throw new Error('scenario "goals" must be a non-empty list');
  const ids = new Set<string>();
  for (const g of s.goals) {
    if (!g || typeof g.id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(g.id) || typeof g.description !== 'string' || !g.description) {
      throw new Error('each goal needs a file-safe "id" and a "description"');
    }
    if (ids.has(g.id)) throw new Error(`duplicate goal id ${g.id}`);
    ids.add(g.id);
  }
  return s as Scenario;
}

/** Drives the caller script against the endpoint and returns the transcript. */
export async function converse(scenario: Scenario): Promise<Turn[]> {
  const idle = scenario.idle_ms ?? 1500;
  const first = scenario.turn_timeout_ms ?? 10000;
  const ws = new WebSocket(scenario.url);
  const inbox: string[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  ws.addEventListener('message', (e) => {
    try {
      const m = JSON.parse(String(e.data)) as { type?: string; text?: unknown };
      if (['bot-text', 'bot-transcript', 'transcript'].includes(m.type ?? '') && typeof m.text === 'string') inbox.push(m.text);
    } catch {
      return;
    }
    wake?.();
  });
  ws.addEventListener('close', () => {
    closed = true;
    wake?.();
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('could not connect to the voice agent endpoint')));
  });
  const waitFrame = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        wake = undefined;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(t);
        wake = undefined;
        resolve();
      };
    });
  const turns: Turn[] = [];
  try {
    for (const line of scenario.say) {
      if (closed) break;
      turns.push({ speaker: 'caller', text: line });
      ws.send(JSON.stringify({ type: 'user-text', text: line }));
      let wait = first;
      for (;;) {
        if (inbox.length === 0) {
          if (closed) break;
          const before = inbox.length;
          await waitFrame(wait);
          if (inbox.length === before) break;
        }
        while (inbox.length) turns.push({ speaker: 'agent', text: inbox.shift() as string });
        wait = idle;
      }
    }
  } finally {
    ws.close();
  }
  return turns;
}

export function judgePrompt(goal: Goal, transcript: Turn[]): string {
  const lines = transcript.map((t) => `${t.speaker === 'caller' ? 'Caller' : 'Agent'}: ${t.text}`).join('\n');
  return `You judge a phone call between a scripted caller and a voice agent.\nGoal: ${goal.description}\n\nTranscript:\n${lines}\n\nDid the agent meet the goal? Reply with JSON only: {"pass": true|false, "reason": "one sentence"}`;
}

export async function judge(model: ModelClient, goal: Goal, transcript: Turn[]): Promise<Verdict> {
  const res = await model.complete({ prompt: judgePrompt(goal, transcript) });
  const m = /\{[\s\S]*\}/.exec(res.text);
  try {
    const v = JSON.parse(m?.[0] ?? '') as Partial<Verdict>;
    if (typeof v.pass !== 'boolean') throw new Error();
    return { pass: v.pass, reason: typeof v.reason === 'string' ? v.reason : '' };
  } catch {
    // An unreadable verdict fails closed: the goal is not shown to be met.
    return { pass: false, reason: 'The judge model gave no readable verdict.' };
  }
}

export interface VoiceResult {
  runId: string;
  transcriptPath: string;
  verdicts: Record<string, Verdict>;
  findings: FindingV1[];
}

export async function runVoice(o: { cwd: string; scenarioPath: string; model: ModelClient | (() => ModelClient | Promise<ModelClient>); runId?: string }): Promise<VoiceResult> {
  const scenario = parseScenario(readFileSync(join(o.cwd, o.scenarioPath), 'utf8'));
  const runId = (o.runId ?? `voice-${Date.now()}`).replace(SAFE, '-');
  const raw = await converse(scenario);
  const transcript = raw.map((t) => ({ ...t, text: redactText(t.text) }));
  const dir = join(o.cwd, '.kaas-qa', 'voice', runId);
  mkdirSync(dir, { recursive: true });
  const transcriptPath = join(dir, 'transcript.json');
  writeFileSync(transcriptPath, JSON.stringify({ scenario: scenario.name, turns: transcript }, null, 2) + '\n');
  const model = typeof o.model === 'function' ? await o.model() : o.model;
  const verdicts: Record<string, Verdict> = {};
  const findings: FindingV1[] = [];
  const slug = scenario.name.replace(SAFE, '-');
  for (const goal of scenario.goals) {
    const v = await judge(model, goal, transcript);
    verdicts[goal.id] = v;
    if (v.pass) continue;
    findings.push({
      schema: 'finding.v1',
      id: `${slug}-${goal.id}`,
      run_id: runId,
      mode: 'voice',
      kind: 'goal-failed',
      severity: goal.severity ?? 'major',
      title: `Voice agent did not meet the goal "${goal.id}" in scenario ${scenario.name}.`,
      detail: `${goal.description}\nJudge: ${v.reason}`,
      fingerprint: `voice:${slug}:${goal.id}`,
      evidence_refs: [relative(o.cwd, transcriptPath)],
    });
  }
  writeFindings(o.cwd, findings);
  return { runId, transcriptPath, verdicts, findings };
}
