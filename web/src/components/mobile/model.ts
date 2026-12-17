/**
 * The Mobile page's logic, free of the DOM so test/web-mobile.test.ts runs it in Node. Shapes mirror
 * GET /api/v1/mobile and GET /api/v1/mobile/runs/:id (src/dashboard/api/routes/mobile*.ts).
 */
export type Platform = 'android' | 'ios';
export type Tone = 'pass' | 'fail' | 'wait' | 'info';

export interface Build {
  name: string;
  platform: Platform;
  bytes: number;
  modified: string;
  path: string;
  /** Set for a build picked in this browser and not yet copied into the workspace. */
  local?: boolean;
  sha256?: string;
}

export interface Device {
  id: string;
  name: string;
  platform: Platform;
  kind: 'emulator' | 'simulator' | 'device';
}

export interface RunRow {
  id: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  total: number;
  passed: number;
  failed: number;
  target: string;
  running: boolean;
}

export interface Overview {
  builds: Build[];
  devices: Device[];
  runs: RunRow[];
}

export interface Step {
  index: number;
  text: string;
  started_at: string;
  duration_ms: number;
  screenshot: string | null;
}

export interface CaseView {
  test_id: string;
  status: string;
  duration_ms: number | null;
  message: string | null;
  steps: Step[];
}

export interface RunDetail {
  run: RunRow;
  cases: CaseView[];
}

/** Where a build must sit for the dashboard to list it and the CLI to install it. */
export const BUILDS_DIR = '.kaas-qa/mobile/builds';
export const ACCEPT = '.apk,.aab,.ipa,.zip';
/** How often the run view asks again while a run is going. */
export const POLL_MS = 3000;

export function platformOf(file: string): Platform | undefined {
  const f = file.toLowerCase();
  if (f.endsWith('.apk') || f.endsWith('.aab')) return 'android';
  if (f.endsWith('.ipa') || f.endsWith('.app') || f.endsWith('.app.zip')) return 'ios';
  return undefined;
}

export const platformLabel = (p: Platform): string => (p === 'ios' ? 'iOS' : 'Android');

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

/** A build picked in the browser. Nothing is sent anywhere: the page shows how to place it in the workspace. */
export function pickBuild(file: { name: string; size: number; lastModified?: number }): Build | { error: string } {
  const platform = platformOf(file.name);
  if (!platform) return { error: `${file.name} is not an app build. Pick an .apk or .aab for Android, or an .ipa or zipped .app for iOS.` };
  if (/[/\\]/.test(file.name) || file.name.startsWith('.')) return { error: `${file.name} is not a plain file name.` };
  return {
    name: file.name,
    platform,
    bytes: file.size,
    modified: new Date(file.lastModified ?? 0).toISOString(),
    path: `${BUILDS_DIR}/${file.name}`,
    local: true,
  };
}

/** Quotes for a POSIX shell only when needed, so the usual names stay readable. */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9._\/:=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Devices that can run the build: same platform, or every device when no build is picked. */
export const devicesFor = (devices: Device[], build?: Build): Device[] => (build ? devices.filter((d) => d.platform === build.platform) : devices);

/** The commands that start the run. A build picked in the browser is copied into the workspace first. */
export function runCommands(o: { build?: Build; device?: Device; tests?: string }): { lines: string[]; missing: string[] } {
  const missing: string[] = [];
  if (!o.build) missing.push('a build');
  if (!o.device) missing.push('a device');
  if (o.build && o.device && o.build.platform !== o.device.platform) missing.push(`an ${platformLabel(o.build.platform)} device for this build`);
  if (missing.length) return { lines: [], missing };
  const b = o.build as Build;
  const d = o.device as Device;
  const lines: string[] = [];
  if (b.local) lines.push(`mkdir -p ${BUILDS_DIR} && cp ${shellQuote(b.name)} ${shellQuote(b.path)}`);
  lines.push(`kaas-qa mobile ${shellQuote(o.tests?.trim() || 'qa')} --device ${shellQuote(d.id)} --app ${shellQuote(b.path)}`);
  return { lines, missing };
}

export function toneOf(status: string): Tone {
  if (status === 'passed' || status === 'finished') return 'pass';
  if (status === 'failed' || status === 'error') return 'fail';
  if (status === 'running' || status === 'queued') return 'wait';
  return 'info';
}

/** One word for a run row: running, passed, or how many failed. */
export function runLabel(r: RunRow): { label: string; tone: Tone } {
  if (r.running) return { label: 'Running', tone: 'wait' };
  if (r.failed > 0) return { label: `${r.failed} failed`, tone: 'fail' };
  if (r.status === 'cancelled') return { label: 'Cancelled', tone: 'info' };
  return { label: 'Passed', tone: 'pass' };
}

export const shouldPoll = (d: RunDetail | undefined): boolean => !!d && d.run.running;

/** The step to show large: the one asked for, else the last step with a screenshot, which is the live view while running. */
export function currentShot(c: CaseView, asked?: number): Step | undefined {
  const shots = c.steps.filter((s) => s.screenshot);
  return shots.find((s) => s.index === asked) ?? shots[shots.length - 1];
}

export function runHref(id: string): string {
  return `/mobile/run/?${new URLSearchParams({ id }).toString()}`;
}

/** A run id from the page URL, or undefined when it is missing or not a plain id. */
export function runIdFrom(search: string): string | undefined {
  const id = new URLSearchParams(search).get('id') ?? '';
  return /^[A-Za-z0-9._-]{1,128}$/.test(id) ? id : undefined;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function duration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}
