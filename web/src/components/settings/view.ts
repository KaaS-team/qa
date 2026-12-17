/**
 * Pure view helpers for the Settings page, over the body of `/api/v1/settings/project`. No DOM here, so the root
 * test suite runs them without a browser. Secrets are write only: these helpers only ever see refs and a set flag.
 */

export interface SecretRef {
  label: string;
  key: string;
  kind: 'file' | 'env';
  ref: string;
  set: boolean | null;
}

export interface ProjectSettings {
  exists: boolean;
  error?: string;
  models: {
    provider: string;
    model: string | null;
    base_url: string | null;
    routes: { step: string; model: string }[];
    prices: { model: string; input_per_mtok: number; output_per_mtok: number }[];
    budget_usd: number | null;
    spent_usd: number;
  };
  observability: { langfuse: { host: string | null; trace_url: string | null; enabled: boolean } };
  integrations: {
    notify: { kind: 'slack' | 'teams'; run_url: string | null; configured: boolean } | null;
    tracker: { tracker: string; destination: string | null; site: string | null; configured: boolean } | null;
  };
  secrets: SecretRef[];
  warnings: string[];
}

export type Tone = 'pass' | 'fail' | 'wait' | 'info';
export type Row = { label: string; value: string; tone?: Tone };

const PROVIDERS: Record<string, string> = {
  'claude-cli': 'Claude Code login (claude -p)',
  'claude-api': 'Claude API, key from a file',
  gateway: 'Model gateway (OpenAI compatible)',
  bedrock: 'Bedrock',
  vertex: 'Vertex',
};

export const usd = (n: number): string => `$${n.toFixed(n !== 0 && Math.abs(n) < 1 ? 4 : 2)}`;

/** The spend line and how close it is to the cap. */
export function spend(m: ProjectSettings['models']): { text: string; percent: number | null; tone: Tone } {
  if (m.budget_usd === null) return { text: `${usd(m.spent_usd)} spent, no cap`, percent: null, tone: 'info' };
  const percent = m.budget_usd > 0 ? Math.min(100, Math.round((m.spent_usd / m.budget_usd) * 100)) : 100;
  const tone: Tone = percent >= 100 ? 'fail' : percent >= 80 ? 'wait' : 'pass';
  return { text: `${usd(m.spent_usd)} of ${usd(m.budget_usd)} (${percent}%)`, percent, tone };
}

export function modelRows(m: ProjectSettings['models']): Row[] {
  const rows: Row[] = [{ label: 'Provider', value: PROVIDERS[m.provider] ?? m.provider }];
  rows.push({ label: 'Default model', value: m.model ?? (m.provider === 'claude-cli' ? 'Chosen by Claude Code' : 'Not set'), tone: m.model || m.provider === 'claude-cli' ? undefined : 'fail' });
  if (m.provider === 'gateway') rows.push({ label: 'Gateway', value: m.base_url ?? 'Not set', tone: m.base_url ? undefined : 'fail' });
  const s = spend(m);
  rows.push({ label: 'Spend cap', value: s.text, tone: s.tone });
  return rows;
}

/** One row per step kind, so a step with no route says it uses the default model. */
export function routeRows(m: ProjectSettings['models'], steps: readonly string[] = ['plan', 'act', 'judge', 'triage']): Row[] {
  return steps.map((step) => {
    const r = m.routes.find((x) => x.step === step);
    return { label: step.charAt(0).toUpperCase() + step.slice(1), value: r ? r.model : `Default (${m.model ?? 'provider default'})` };
  });
}

export function observabilityRows(o: ProjectSettings['observability']): Row[] {
  const l = o.langfuse;
  if (!l.host) return [{ label: 'Langfuse', value: 'Off. Set observe.langfuse.host and its two key files.', tone: 'info' }];
  return [
    { label: 'Langfuse', value: l.enabled ? 'On: every model call is traced' : 'Off: a key file is missing or empty', tone: l.enabled ? 'pass' : 'wait' },
    { label: 'Host', value: l.host },
  ];
}

/** A run's trace link. The trace id is derived from the run id by the runner (src/observe), passed in here. */
export const traceLink = (template: string | null, traceId: string): string | null => (template ? template.replace('{trace}', encodeURIComponent(traceId)) : null);

export function integrationRows(i: ProjectSettings['integrations']): Row[] {
  const rows: Row[] = [];
  if (i.notify) rows.push({ label: i.notify.kind === 'teams' ? 'Teams' : 'Slack', value: i.notify.configured ? 'Connected' : 'Webhook file missing', tone: i.notify.configured ? 'pass' : 'fail' });
  else rows.push({ label: 'Chat', value: 'Not connected. Set notify.webhook_file.', tone: 'info' });
  if (i.tracker) {
    const name = i.tracker.tracker.charAt(0).toUpperCase() + i.tracker.tracker.slice(1);
    const where = i.tracker.destination ? ` to ${i.tracker.destination}` : '';
    rows.push({ label: name, value: i.tracker.configured ? `Files bugs${where}` : 'Token file missing', tone: i.tracker.configured ? 'pass' : 'fail' });
  } else rows.push({ label: 'Bug tracker', value: 'Not connected. Set tracker in the config.', tone: 'info' });
  return rows;
}

/** Status only. A secret's value is never sent to the page, so there is nothing to reveal. */
export function secretStatus(s: SecretRef): { text: string; tone: Tone } {
  if (s.set === null) return { text: 'Read at run time', tone: 'info' };
  return s.set ? { text: 'Set', tone: 'pass' } : { text: 'Not set', tone: 'fail' };
}

/** How to write a secret. Values go straight to where the runner reads them, never through the web app. */
export function howToSet(s: SecretRef): string {
  return s.kind === 'file'
    ? `Write the value to ${s.ref} on the dashboard host and make it readable by you only (chmod 600).`
    : `Set ${s.ref} in the environment where tests run, such as a CI secret.`;
}
