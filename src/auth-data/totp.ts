// TOTP (RFC 6238) on top of HOTP (RFC 4226), standard library only.
import { createHmac } from 'node:crypto';

export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

export interface TotpOptions {
  /** Unix time in milliseconds. Defaults to now. */
  time?: number;
  digits?: number;
  period?: number;
  algorithm?: TotpAlgorithm;
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('TOTP seed is not valid base32.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function hotp(key: Buffer, counter: bigint, digits = 6, algorithm: TotpAlgorithm = 'sha1'): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter);
  const hmac = createHmac(algorithm, key).update(msg).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const bin = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** Generate a code from a raw key (bytes). */
export function totpFromKey(key: Buffer, opts: TotpOptions = {}): string {
  const period = opts.period ?? 30;
  const seconds = Math.floor((opts.time ?? Date.now()) / 1000);
  return hotp(key, BigInt(Math.floor(seconds / period)), opts.digits ?? 6, opts.algorithm ?? 'sha1');
}

/** Generate a code from a base32 seed, the form authenticator apps and config files use. */
export function totp(seedBase32: string, opts: TotpOptions = {}): string {
  return totpFromKey(base32Decode(seedBase32), opts);
}
