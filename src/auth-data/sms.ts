// SMS providers: read the latest text sent to a number. Twilio test numbers are config; tests use the fake.
import type { FetchFn } from './inbox.ts';

export interface Sms {
  id: string;
  to: string;
  from: string;
  body: string;
  receivedAt: number;
}

export interface SmsProvider {
  latest(to: string): Promise<Sms | undefined>;
}

/** The first run of 4 to 8 digits in a message, the usual one-time code. */
export function extractCode(body: string): string | undefined {
  return /\b\d{4,8}\b/.exec(body)?.[0];
}

export class FakeSms implements SmsProvider {
  readonly messages: Sms[] = [];
  deliver(sms: Partial<Sms> & { to: string; body: string }): Sms {
    const full: Sms = {
      id: sms.id ?? `sms-${this.messages.length + 1}`,
      to: sms.to,
      from: sms.from ?? '+15005550006',
      body: sms.body,
      receivedAt: sms.receivedAt ?? this.messages.length,
    };
    this.messages.push(full);
    return full;
  }
  async latest(to: string): Promise<Sms | undefined> {
    return this.messages.filter((m) => m.to === to).sort((a, b) => b.receivedAt - a.receivedAt)[0];
  }
}

export interface TwilioConfig {
  accountSid: string;
  /** Resolved from a secret ref by the caller. Never stored in config or evidence. */
  authToken: string;
  fetch?: FetchFn;
}

/** Twilio Messages API, newest first. */
export class TwilioSms implements SmsProvider {
  readonly #cfg: TwilioConfig;
  constructor(cfg: TwilioConfig) {
    this.#cfg = cfg;
  }
  async latest(to: string): Promise<Sms | undefined> {
    const f = this.#cfg.fetch ?? (fetch as unknown as FetchFn);
    const auth = Buffer.from(`${this.#cfg.accountSid}:${this.#cfg.authToken}`).toString('base64');
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.#cfg.accountSid)}/Messages.json?To=${encodeURIComponent(to)}&PageSize=1`;
    const res = await f(url, { headers: { authorization: `Basic ${auth}` } });
    if (!res.ok) throw new Error(`The SMS service answered with status ${res.status}.`);
    const body = (await res.json()) as {
      messages?: { sid: string; to: string; from: string; body: string; date_sent?: string }[];
    };
    const m = body.messages?.[0];
    if (!m) return undefined;
    return { id: m.sid, to: m.to, from: m.from, body: m.body, receivedAt: m.date_sent ? Date.parse(m.date_sent) : 0 };
  }
}
