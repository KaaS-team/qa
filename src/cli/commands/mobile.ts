/** kaas-qa mobile: run tests on an Android or iOS device through mobile-mcp. Owned by A03. */
import { parseArgs } from 'node:util';
import { CACHE_MODES, isCacheMode, type CacheMode } from '../../replay/index.ts';
import { defineCommand } from '../types.ts';

const mobileRun = () => import('../../mobile/driver-run.ts');

const USAGE = `usage: kaas-qa mobile <file|dir>... --device <id> [--app <apk|ipa|app>] [--app-id <package>] [--cache ${CACHE_MODES.join('|')}]`;

export interface MobileArgs {
  paths: string[];
  device: string;
  app?: string;
  appId?: string;
  cacheMode?: CacheMode;
}

export function parseMobileArgs(argv: string[]): MobileArgs | { error: string } {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { device: { type: 'string' }, app: { type: 'string' }, 'app-id': { type: 'string' }, cache: { type: 'string' } },
    });
  } catch (e) {
    return { error: `${(e as Error).message}\n${USAGE}` };
  }
  const v = args.values;
  if (!v.device || args.positionals.length === 0) return { error: USAGE };
  if (v.cache !== undefined && !isCacheMode(v.cache)) return { error: `--cache must be one of ${CACHE_MODES.join(', ')}.\n${USAGE}` };
  return {
    paths: args.positionals,
    device: v.device,
    ...(v.app ? { app: v.app } : {}),
    ...(v['app-id'] ? { appId: v['app-id'] } : {}),
    ...(v.cache ? { cacheMode: v.cache as CacheMode } : {}),
  };
}

export default defineCommand({
  name: 'mobile',
  summary: 'Run tests on an Android or iOS device through mobile-mcp.',
  owner: 'A03',
  usage: USAGE,
  async run(ctx) {
    const a = parseMobileArgs(ctx.argv);
    if ('error' in a) {
      ctx.err(a.error);
      return 2;
    }
    try {
      const { runMobile } = await mobileRun();
      const r = await runMobile({ cwd: ctx.cwd, ...a });
      for (const c of r.run.cases) ctx.out(`${c.status.padEnd(7)} ${c.test_id}`);
      for (const m of r.messages) ctx.err(m);
      return r.blocking.length === 0 ? 0 : 1;
    } catch (e) {
      ctx.err((e as Error).message);
      return 1;
    }
  },
});
