/**
 * A virtual passkey authenticator for evals and unit tests. It holds an ES256 key pair and a signature counter,
 * the same shape as the one Playwright adds to a real browser with the CDP WebAuthn domain.
 * The fixture signs `challenge:counter` where a real relying party checks authenticator data and a client data hash.
 */
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import type { Action, ActionResult } from '../../eval.ts';

export class VirtualAuthenticator {
  readonly credentialId = randomBytes(16).toString('base64url');
  counter = 0;
  readonly #privateKey: KeyObject;
  readonly publicKey: string;

  constructor() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.#privateKey = pair.privateKey;
    this.publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  }

  /** Sign a challenge and bump the counter, as an authenticator does on every use. */
  assert(challenge: string): { credentialId: string; counter: number; signature: string } {
    this.counter += 1;
    const signature = createSign('SHA256').update(`${challenge}:${this.counter}`).sign(this.#privateKey).toString('base64');
    return { credentialId: this.credentialId, counter: this.counter, signature };
  }
}

const authenticators = new Map<string, VirtualAuthenticator>();
const lastAssertion = new Map<string, Record<string, unknown>>();

const authenticatorFor = (baseUrl: string, name: string) => {
  const key = `${baseUrl}#${name}`;
  let a = authenticators.get(key);
  if (!a) authenticators.set(key, (a = new VirtualAuthenticator()));
  return a;
};

async function post(baseUrl: string, path: string, body: unknown): Promise<ActionResult> {
  const res = await fetch(baseUrl + path, { method: 'POST', body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}

/** Eval actions: `passkey.register`, `passkey.login` and `passkey.replay`. */
export const actions: Record<string, Action> = {
  'passkey.register': async ({ baseUrl, args }) => {
    const options = await post(baseUrl, '/api/passkeys/register/options', { session: args.session });
    if (options.status !== 200) return options;
    const a = authenticatorFor(baseUrl, String(args.authenticator ?? 'main'));
    return post(baseUrl, '/api/passkeys/register', {
      session: args.session,
      challenge: (options.json as { challenge: string }).challenge,
      credentialId: a.credentialId,
      publicKey: a.publicKey,
    });
  },
  'passkey.login': async ({ baseUrl, args }) => {
    const options = await post(baseUrl, '/api/passkeys/login/options', { email: args.email });
    const challenge = (options.json as { challenge: string }).challenge;
    const a = authenticatorFor(baseUrl, String(args.authenticator ?? 'main'));
    const assertion = a.assert(challenge);
    const body = { challenge, ...assertion, ...(args.tamper ? { signature: Buffer.from('not a signature').toString('base64') } : {}) };
    lastAssertion.set(baseUrl, body);
    return post(baseUrl, '/api/passkeys/login', body);
  },
  'passkey.replay': async ({ baseUrl }) => {
    const body = lastAssertion.get(baseUrl);
    if (!body) throw new Error('No earlier passkey login to replay.');
    return post(baseUrl, '/api/passkeys/login', body);
  },
};
