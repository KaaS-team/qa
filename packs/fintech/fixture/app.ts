/** Fixture bank for the fintech pack: MFA, passkeys and sandbox KYC. In memory and deterministic. */
import { createPublicKey, createVerify, randomBytes } from 'node:crypto';
import { totp } from '../../../src/auth-data/index.ts';
import { HttpError, listen, makeHandler, num, str, type Routes, type RunningFixture } from '../../server.ts';

export { actions } from './virtual-authenticator.ts';

const MAX_MFA_FAILURES = 5;
const TRANSFER_LIMIT = 100_000;
const TODAY = '2026-11-26';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

type KycStatus = 'none' | 'approved' | 'rejected' | 'manual_review';
interface Passkey { credentialId: string; publicKey: string; counter: number }
interface User {
  id: string;
  email: string;
  password: string;
  seed?: string;
  mfaOn: boolean;
  lastStep: number;
  failures: number;
  recovery: Set<string>;
  passkeys: Passkey[];
  kyc: { status: KycStatus; reason?: string };
  balance: number;
}

/** Sandbox KYC rules, set by the end of the document number as most identity vendors' sandboxes do. */
export function kycDecision(documentNumber: string, dob: string, country: string): { status: KycStatus; reason?: string } {
  if (country === 'KP') return { status: 'rejected', reason: 'restricted_country' };
  const age = Number(TODAY.slice(0, 4)) - Number(dob.slice(0, 4)) - (TODAY.slice(5) < dob.slice(5) ? 1 : 0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || age < 18) return { status: 'rejected', reason: 'age_requirement' };
  if (documentNumber.endsWith('0000')) return { status: 'approved' };
  if (documentNumber.endsWith('1111')) return { status: 'rejected', reason: 'document_unreadable' };
  if (documentNumber.endsWith('2222')) return { status: 'manual_review' };
  return { status: 'rejected', reason: 'document_unknown' };
}

/** A code is good for the current 30 second step and one either side. Returns the step it matched. */
function matchStep(seed: string, code: string, now: number): number | undefined {
  for (const offset of [0, -1, 1]) {
    const time = now + offset * 30_000;
    if (totp(seed, { time }) === code) return Math.floor(time / 30_000);
  }
  return undefined;
}

export function createBankRoutes(): Routes {
  const users = new Map<string, User>();
  const sessions = new Map<string, string>();
  const challenges = new Map<string, { userId?: string; kind: 'mfa' | 'register' | 'login' }>();
  const json = (value: unknown, status = 200) => ({ status, json: value });

  const byEmail = (email: string) => [...users.values()].find((u) => u.email === email);
  const session = (raw: unknown): User => {
    const id = sessions.get(str(raw));
    if (!id) throw new HttpError(401, 'not_signed_in');
    return users.get(id) as User;
  };
  const open = (u: User) => {
    const token = `sess-${sessions.size + 1}`;
    sessions.set(token, u.id);
    return token;
  };
  const newChallenge = (kind: 'mfa' | 'register' | 'login', userId?: string) => {
    const id = `${kind}-${randomBytes(8).toString('hex')}`;
    challenges.set(id, { kind, ...(userId ? { userId } : {}) });
    return id;
  };
  /** Challenges are single use: this reads and removes it. */
  const takeChallenge = (id: unknown, kind: 'mfa' | 'register' | 'login') => {
    const c = challenges.get(str(id));
    if (!c || c.kind !== kind) throw new HttpError(401, 'challenge_invalid');
    challenges.delete(str(id));
    return c;
  };

  return {
    'POST /api/register': ({ body }) => {
      const email = str(body.email).toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(422, 'email_invalid');
      if (str(body.password).length < 8) throw new HttpError(422, 'password_too_short');
      if (byEmail(email)) throw new HttpError(409, 'email_taken');
      const u: User = { id: `user-${users.size + 1}`, email, password: str(body.password), mfaOn: false, lastStep: 0, failures: 0, recovery: new Set(), passkeys: [], kyc: { status: 'none' }, balance: 500_000 };
      users.set(u.id, u);
      return json({ userId: u.id }, 201);
    },
    'POST /api/login': ({ body }) => {
      const u = byEmail(str(body.email).toLowerCase());
      if (!u || u.password !== str(body.password)) throw new HttpError(401, 'invalid_credentials');
      if (u.failures >= MAX_MFA_FAILURES) throw new HttpError(423, 'locked');
      if (u.mfaOn) return json({ mfaRequired: true, challenge: newChallenge('mfa', u.id) });
      return json({ session: open(u), userId: u.id });
    },
    // MFA
    'POST /api/mfa/enroll': ({ body }) => {
      const u = session(body.session);
      if (u.mfaOn) throw new HttpError(409, 'mfa_already_on');
      u.seed = Array.from(randomBytes(16), (b) => BASE32[b % 32]).join('');
      return json({ seed: u.seed, otpauth: `otpauth://totp/Fixture%20Bank:${u.email}?secret=${u.seed}&issuer=Fixture%20Bank` });
    },
    'POST /api/mfa/confirm': ({ body }) => {
      const u = session(body.session);
      if (!u.seed) throw new HttpError(409, 'mfa_not_started');
      if (matchStep(u.seed, str(body.code), Date.now()) === undefined) throw new HttpError(401, 'mfa_code_invalid');
      u.mfaOn = true;
      u.recovery = new Set(Array.from({ length: 4 }, () => `rc-${randomBytes(4).toString('hex')}`));
      return json({ enabled: true, recoveryCodes: [...u.recovery] });
    },
    'POST /api/mfa/verify': ({ body }) => {
      const c = challenges.get(str(body.challenge));
      if (!c || c.kind !== 'mfa') throw new HttpError(401, 'challenge_invalid');
      const u = users.get(c.userId ?? '') as User;
      if (u.failures >= MAX_MFA_FAILURES) throw new HttpError(423, 'locked');
      const fail = (code: string): never => {
        u.failures += 1;
        if (u.failures >= MAX_MFA_FAILURES) throw new HttpError(423, 'locked');
        throw new HttpError(401, code);
      };
      if (str(body.recoveryCode)) {
        if (!u.recovery.delete(str(body.recoveryCode))) return fail('recovery_code_invalid');
      } else {
        const step = u.seed ? matchStep(u.seed, str(body.code), Date.now()) : undefined;
        if (step === undefined) return fail('mfa_code_invalid');
        if (step <= u.lastStep) return fail('mfa_code_reused');
        u.lastStep = step;
      }
      challenges.delete(str(body.challenge));
      u.failures = 0;
      return json({ session: open(u), userId: u.id });
    },
    // Passkeys
    'POST /api/passkeys/register/options': ({ body }) => {
      const u = session(body.session);
      return json({ challenge: newChallenge('register', u.id), userId: u.id });
    },
    'POST /api/passkeys/register': ({ body }) => {
      const u = session(body.session);
      const c = takeChallenge(body.challenge, 'register');
      if (c.userId !== u.id) throw new HttpError(401, 'challenge_invalid');
      if (!str(body.credentialId) || !str(body.publicKey)) throw new HttpError(422, 'credential_invalid');
      u.passkeys.push({ credentialId: str(body.credentialId), publicKey: str(body.publicKey), counter: 0 });
      return json({ registered: true, passkeys: u.passkeys.length }, 201);
    },
    'POST /api/passkeys/login/options': ({ body }) => {
      const u = byEmail(str(body.email).toLowerCase());
      // An unknown email gets a challenge too, so the reply does not reveal who has an account.
      return json({ challenge: newChallenge('login', u?.id), allowCredentials: u?.passkeys.map((p) => p.credentialId) ?? [] });
    },
    'POST /api/passkeys/login': ({ body }) => {
      takeChallenge(body.challenge, 'login');
      const owner = [...users.values()].find((u) => u.passkeys.some((p) => p.credentialId === str(body.credentialId)));
      const key = owner?.passkeys.find((p) => p.credentialId === str(body.credentialId));
      if (!owner || !key) throw new HttpError(401, 'credential_unknown');
      const counter = num(body.counter);
      let ok = false;
      try {
        ok = createVerify('SHA256')
          .update(`${str(body.challenge)}:${counter}`)
          .verify(createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(str(body.signature), 'base64'));
      } catch {
        ok = false;
      }
      if (!ok) throw new HttpError(401, 'signature_invalid');
      if (counter <= key.counter) throw new HttpError(401, 'counter_regressed');
      key.counter = counter;
      // A passkey is already two factors, so it skips the MFA step.
      return json({ session: open(owner), userId: owner.id });
    },
    // KYC and transfers
    'POST /api/kyc': ({ body }) => {
      const u = session(body.session);
      if (u.kyc.status === 'approved') throw new HttpError(409, 'kyc_already_approved');
      u.kyc = kycDecision(str(body.documentNumber), str(body.dob), str(body.country));
      return json({ status: u.kyc.status, ...(u.kyc.reason ? { reason: u.kyc.reason } : {}) });
    },
    'GET /api/kyc': ({ query }) => {
      const u = session(query.get('session'));
      return json({ status: u.kyc.status, ...(u.kyc.reason ? { reason: u.kyc.reason } : {}) });
    },
    // Sandbox control: the vendor's manual review finishes.
    'POST /api/sandbox/kyc/:userId/decision': ({ params, body }) => {
      const u = users.get(params.userId ?? '');
      if (!u || u.kyc.status !== 'manual_review') throw new HttpError(409, 'not_in_review');
      u.kyc = str(body.decision) === 'approved' ? { status: 'approved' } : { status: 'rejected', reason: 'review_failed' };
      return json({ status: u.kyc.status });
    },
    'POST /api/transfers': ({ body }) => {
      const u = session(body.session);
      if (u.kyc.status !== 'approved') throw new HttpError(403, 'kyc_required');
      const amount = num(body.amount);
      if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(422, 'amount_invalid');
      if (amount > TRANSFER_LIMIT) throw new HttpError(422, 'over_limit');
      if (amount > u.balance) throw new HttpError(422, 'insufficient_funds');
      u.balance -= amount;
      return json({ sent: amount, balance: u.balance }, 201);
    },
  };
}

/** Start the fixture bank on a free local port. */
export function startFixture(): Promise<RunningFixture> {
  return listen(makeHandler(createBankRoutes(), new URL('./index.html', import.meta.url)));
}
