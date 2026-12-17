/** Scan targets, resolved: the shared net guard on top of the origin allowlist in `./index.ts`. */
import { assertSafeTarget, type AllowEntry, type Resolver } from '../net/index.ts';

/** Allowed targets as guard entries. Origins and bare hosts keep their meaning; objects may set allowPrivate. */
export async function assertResolvedTarget(target: string, allowed: AllowEntry[], resolver?: Resolver): Promise<URL> {
  return assertSafeTarget(target, allowed, resolver);
}
