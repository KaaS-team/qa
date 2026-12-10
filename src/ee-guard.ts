/**
 * Loads the enterprise guard only when a workspace asks for it. The npm package ships without
 * `src/ee`, so a configured workspace must fail here and never serve without sign-in.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EeGuard } from './ee/guard.ts';

export const eeDir = (root: string): string => join(root, '.kaas-qa', 'ee');

const eeConfig = () => import('./ee/config.ts');

export async function eeGuard(root: string, log?: (line: string) => void): Promise<EeGuard | undefined> {
  const path = join(eeDir(root), 'config.json');
  if (!existsSync(path)) return undefined;
  let ee: Awaited<ReturnType<typeof eeConfig>>;
  try {
    ee = await eeConfig();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw e;
    throw new Error(`${path} turns on enterprise controls, which the npm package does not include. Run the enterprise build, or remove the file to serve without sign-in.`);
  }
  return ee.loadGuard(root, log);
}
