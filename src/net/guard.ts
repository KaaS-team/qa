/**
 * The one network guard for load, scan and fuzz. A host must be on the allowlist by name, and it must not resolve
 * to a loopback, link-local (cloud metadata), private or unique-local address, unless its entry says `allowPrivate: true`.
 * Resolution is injectable so tests need no DNS. A host that does not resolve is refused: fail closed.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** An allowlist entry: a host (or host:port, or origin) or an object that can also permit private addresses. */
export type AllowEntry = string | { host: string; allowPrivate?: boolean };

/** Resolves a host name to its addresses. */
export type Resolver = (host: string) => Promise<string[]>;

export class NetRefused extends Error {}

export const systemResolver: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

function v4Private(a: number[]): boolean {
  const [x, y] = [a[0]!, a[1]!];
  return (
    x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) ||
    (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || x >= 224
  );
}

/** True for loopback, link-local, private, unique-local, unspecified and multicast addresses (v4 and v6). */
export function isPrivateAddress(addr: string): boolean {
  const ip = addr.replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase();
  const kind = isIP(ip);
  if (kind === 4) return v4Private(ip.split('.').map(Number));
  if (kind !== 6) return true; // not an address at all: refuse
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return v4Private(mapped[1]!.split('.').map(Number));
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return v4Private([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  }
  if (ip === '::' || ip === '::1') return true;
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

/** The entry that names this URL's host (host:port or bare host, or an origin), or undefined. */
export function findEntry(url: URL, entries: AllowEntry[]): Exclude<AllowEntry, string> | undefined {
  for (const e of entries) {
    const obj = typeof e === 'string' ? { host: e } : e;
    const h = obj.host.toLowerCase();
    let match = h === url.host.toLowerCase() || h === url.hostname.toLowerCase();
    if (!match && /^https?:\/\//.test(h)) {
      try {
        match = new URL(h).origin === url.origin;
      } catch {
        match = false;
      }
    }
    if (match) return obj;
  }
  return undefined;
}

/** Throws NetRefused unless the URL is http(s), allowlisted by name, and resolves only to public addresses (or allowPrivate). */
export async function assertSafeTarget(target: string | URL, entries: AllowEntry[], resolver: Resolver = systemResolver): Promise<URL> {
  let url: URL;
  try {
    url = typeof target === 'string' ? new URL(target) : target;
  } catch {
    throw new NetRefused(`target ${String(target)} is not a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new NetRefused(`target ${url.href} must be http or https.`);
  if (url.username || url.password) throw new NetRefused('target must not carry credentials in the URL.');
  const entry = findEntry(url, entries);
  if (!entry) throw new NetRefused(`target host ${url.host} is not allowlisted. Refusing it.`);
  if (entry.allowPrivate === true) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addrs: string[];
  try {
    addrs = isIP(host) ? [host] : await resolver(host);
  } catch {
    throw new NetRefused(`target host ${url.host} did not resolve. Refusing it.`);
  }
  if (addrs.length === 0) throw new NetRefused(`target host ${url.host} did not resolve. Refusing it.`);
  const bad = addrs.find(isPrivateAddress);
  if (bad) {
    throw new NetRefused(`target host ${url.host} resolves to ${bad}, a loopback, link-local or private address. Set allowPrivate: true on its allowlist entry if that is intended.`);
  }
  return url;
}
