/**
 * GET /api/v1/mobile: what the Mobile page needs to start a run. Builds are app files in .kaas-qa/mobile/builds/,
 * devices come from .kaas-qa/mobile/devices.json (written by hand or by a device farm), and runs are the run.v1 files
 * with mode mobile. The API is read only, so a build lands in the builds folder by copy or by CI, not by upload here.
 * Owned by B09. The helpers are exported for mobile-run.ts, the only other mobile route.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { RunV1 } from '../../../contracts/index.ts';
import { summarizeRun, type Store } from '../../data.ts';
import type { ApiRoute } from '../types.ts';

export const MOBILE_DIR = ['.kaas-qa', 'mobile'] as const;
export type Platform = 'android' | 'ios';

export interface MobileBuild {
  name: string;
  platform: Platform;
  bytes: number;
  modified: string;
  /** The path the CLI takes as --app, relative to the workspace root. */
  path: string;
}

export interface MobileDevice {
  id: string;
  name: string;
  platform: Platform;
  kind: 'emulator' | 'simulator' | 'device';
}

/** `.apk` and `.aab` are Android; `.ipa`, `.app` and a zipped `.app` are iOS. Anything else is not a build. */
export function platformOf(file: string): Platform | undefined {
  const f = file.toLowerCase();
  if (f.endsWith('.apk') || f.endsWith('.aab')) return 'android';
  if (f.endsWith('.ipa') || f.endsWith('.app') || f.endsWith('.app.zip')) return 'ios';
  return undefined;
}

export function listBuilds(root: string): MobileBuild[] {
  const dir = join(root, ...MOBILE_DIR, 'builds');
  if (!existsSync(dir)) return [];
  const out: MobileBuild[] = [];
  for (const name of readdirSync(dir)) {
    const platform = platformOf(name);
    if (!platform || name.startsWith('.')) continue;
    let st;
    try {
      st = statSync(join(dir, name));
    } catch {
      continue;
    }
    // A .app is a folder on macOS; its size is not meaningful from here, so it reports 0.
    out.push({ name, platform, bytes: st.isFile() ? st.size : 0, modified: st.mtime.toISOString(), path: [...MOBILE_DIR, 'builds', name].join('/') });
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified) || a.name.localeCompare(b.name));
}

const KINDS = new Set(['emulator', 'simulator', 'device']);
const ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Devices from devices.json. A malformed file or entry is skipped, never an error. */
export function listDevices(root: string): MobileDevice[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(root, ...MOBILE_DIR, 'devices.json'), 'utf8'));
  } catch {
    return [];
  }
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { devices?: unknown }).devices) ? (raw as { devices: unknown[] }).devices : [];
  const seen = new Set<string>();
  const out: MobileDevice[] = [];
  for (const d of list) {
    if (!d || typeof d !== 'object') continue;
    const { id, name, platform, kind } = d as Record<string, unknown>;
    if (typeof id !== 'string' || !ID.test(id) || seen.has(id)) continue;
    if (platform !== 'android' && platform !== 'ios') continue;
    seen.add(id);
    out.push({
      id,
      name: typeof name === 'string' && name.trim() ? name.trim() : id,
      platform,
      kind: typeof kind === 'string' && KINDS.has(kind) ? (kind as MobileDevice['kind']) : platform === 'ios' ? 'simulator' : 'emulator',
    });
  }
  return out;
}

/** The device or app id a mobile run targeted, from the reserved https://mobile.invalid/<id> target. */
export function targetOf(run: RunV1): string {
  const m = /^https:\/\/mobile\.invalid\/([^/?#]+)/.exec(run.target_url);
  if (!m) return run.target_url;
  try {
    return decodeURIComponent(m[1] as string);
  } catch {
    return m[1] as string;
  }
}

export const mobileRuns = (store: Store): RunV1[] => store.runs().filter((r) => r.mode === 'mobile');

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/mobile',
  scope: 'run.read',
  handler: ({ store }) => ({
    body: {
      builds: listBuilds(store.root),
      devices: listDevices(store.root),
      runs: mobileRuns(store).map((r) => {
        const summary = summarizeRun(r);
        return { ...summary, target: targetOf(r), running: summary.status === 'running' };
      }),
    },
  }),
};
export default route;
