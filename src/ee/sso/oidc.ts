/**
 * OIDC login: authorization code with PKCE (S256) and ID token verification against the issuer's JWKS.
 * Built on node:crypto and fetch; no OIDC library. Only asymmetric algorithms are accepted, so `none`
 * and the HS family can never verify. Errors never carry the token.
 */
import { createHash, createPublicKey, randomBytes, verify, constants, type JsonWebKey, type KeyObject } from 'node:crypto';
import { ContractError, REASON } from '../contract.ts';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  /** Confidential clients only; leave out for a public client using PKCE alone. */
  clientSecret?: string;
  redirectUri: string;
  scopes?: string[];
  /** Allowed clock drift in seconds. Default 60. */
  skewSec?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
export interface IdTokenClaims { iss: string; sub: string; aud: string | string[]; exp: number; iat?: number; nbf?: number; nonce?: string; azp?: string; email?: string; preferred_username?: string; [k: string]: unknown }

const b64u = (b: Buffer) => b.toString('base64url');
const unauth = () => new ContractError(REASON.identityUnauthenticated);

type AlgSpec = { hash: 'sha256' | 'sha384' | 'sha512'; kty: 'RSA' | 'EC'; pss?: boolean; crv?: string };
const ALGS: Record<string, AlgSpec> = {
  RS256: { hash: 'sha256', kty: 'RSA' },
  RS384: { hash: 'sha384', kty: 'RSA' },
  RS512: { hash: 'sha512', kty: 'RSA' },
  PS256: { hash: 'sha256', kty: 'RSA', pss: true },
  ES256: { hash: 'sha256', kty: 'EC', crv: 'P-256' },
  ES384: { hash: 'sha384', kty: 'EC', crv: 'P-384' },
};

export interface AuthorizationRequest { url: string; state: string; nonce: string; codeVerifier: string }

export class OidcClient {
  private readonly c: OidcConfig;
  private disc?: Discovery;
  private keys = new Map<string, { jwk: JsonWebKey & { kid?: string; alg?: string; use?: string }; key: KeyObject }>();
  private keysAt = 0;

  constructor(c: OidcConfig) {
    this.c = { ...c, issuer: c.issuer.replace(/\/+$/, '') };
  }

  private get f(): typeof fetch {
    return this.c.fetch ?? fetch;
  }

  private now(): number {
    return (this.c.now ?? Date.now)();
  }

  async discover(): Promise<Discovery> {
    if (this.disc) return this.disc;
    const res = await this.f(`${this.c.issuer}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
    const d = (await res.json()) as Discovery;
    if (d.issuer?.replace(/\/+$/, '') !== this.c.issuer) throw new Error('OIDC discovery issuer does not match the configured issuer');
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) if (typeof d[k] !== 'string') throw new Error(`OIDC discovery lacks ${k}`);
    this.disc = d;
    return d;
  }

  /** The URL to send the browser to, with fresh state, nonce and PKCE verifier the caller must keep. */
  async authorizationRequest(): Promise<AuthorizationRequest> {
    const d = await this.discover();
    const state = b64u(randomBytes(24));
    const nonce = b64u(randomBytes(24));
    const codeVerifier = b64u(randomBytes(48));
    const u = new URL(d.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.c.clientId,
      redirect_uri: this.c.redirectUri,
      scope: (this.c.scopes ?? ['openid', 'email', 'profile']).join(' '),
      state,
      nonce,
      code_challenge: b64u(createHash('sha256').update(codeVerifier).digest()),
      code_challenge_method: 'S256',
    }).toString();
    return { url: u.toString(), state, nonce, codeVerifier };
  }

  /** Redeems the code at the token endpoint and returns the verified claims plus the raw ID token. */
  async exchange(code: string, o: { codeVerifier: string; nonce: string }): Promise<{ idToken: string; claims: IdTokenClaims }> {
    const d = await this.discover();
    const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.c.redirectUri, client_id: this.c.clientId, code_verifier: o.codeVerifier });
    if (this.c.clientSecret) form.set('client_secret', this.c.clientSecret);
    const res = await this.f(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() });
    if (!res.ok) throw unauth();
    const tok = (await res.json()) as { id_token?: string };
    if (typeof tok.id_token !== 'string') throw unauth();
    return { idToken: tok.id_token, claims: await this.verifyIdToken(tok.id_token, { nonce: o.nonce }) };
  }

  private async loadKeys(force: boolean): Promise<void> {
    // A refetch for an unknown kid is allowed at most once a minute, so a bad token cannot hammer the IdP.
    if (!force && this.keys.size) return;
    if (force && this.keys.size && this.now() - this.keysAt < 60_000) return;
    const d = await this.discover();
    const res = await this.f(d.jwks_uri);
    if (!res.ok) throw new Error(`JWKS fetch failed: HTTP ${res.status}`);
    const set = (await res.json()) as { keys?: (JsonWebKey & { kid?: string; alg?: string; use?: string })[] };
    const next = new Map<string, { jwk: JsonWebKey & { kid?: string; alg?: string; use?: string }; key: KeyObject }>();
    for (const jwk of set.keys ?? []) {
      if (jwk.use && jwk.use !== 'sig') continue;
      try {
        next.set(jwk.kid ?? '', { jwk, key: createPublicKey({ key: jwk, format: 'jwk' }) });
      } catch {
        // A key this runtime cannot import is skipped; a token naming it fails to verify.
      }
    }
    this.keys = next;
    this.keysAt = this.now();
  }

  /** Verifies signature and claims. Throws ErrUnauthenticated for anything wrong, with no detail from the token. */
  async verifyIdToken(token: string, o: { nonce?: string } = {}): Promise<IdTokenClaims> {
    const parts = token.split('.');
    if (parts.length !== 3) throw unauth();
    let header: { alg?: string; kid?: string };
    let claims: IdTokenClaims;
    try {
      header = JSON.parse(Buffer.from(parts[0] as string, 'base64url').toString('utf8')) as typeof header;
      claims = JSON.parse(Buffer.from(parts[1] as string, 'base64url').toString('utf8')) as IdTokenClaims;
    } catch {
      throw unauth();
    }
    const spec = header.alg ? ALGS[header.alg] : undefined;
    if (!spec || typeof claims !== 'object' || claims === null) throw unauth();
    await this.loadKeys(false);
    let entry = this.keys.get(header.kid ?? '');
    if (!entry) {
      await this.loadKeys(true);
      entry = this.keys.get(header.kid ?? '');
    }
    if (!entry || entry.jwk.kty !== spec.kty || (entry.jwk.alg && entry.jwk.alg !== header.alg) || (spec.crv && entry.jwk.crv !== spec.crv)) throw unauth();
    const data = Buffer.from(`${parts[0]}.${parts[1]}`);
    const sig = Buffer.from(parts[2] as string, 'base64url');
    const ok = verify(spec.hash, data, spec.pss ? { key: entry.key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : spec.kty === 'EC' ? { key: entry.key, dsaEncoding: 'ieee-p1363' } : entry.key, sig);
    if (!ok) throw unauth();

    const nowSec = Math.floor(this.now() / 1000);
    const skew = this.c.skewSec ?? 60;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== this.c.issuer && claims.iss !== `${this.c.issuer}/`) throw unauth();
    if (!aud.includes(this.c.clientId)) throw unauth();
    if (aud.length > 1 && claims.azp !== this.c.clientId) throw unauth();
    if (claims.azp !== undefined && claims.azp !== this.c.clientId) throw unauth();
    if (typeof claims.exp !== 'number' || claims.exp + skew <= nowSec) throw unauth();
    if (typeof claims.nbf === 'number' && claims.nbf - skew > nowSec) throw unauth();
    if (typeof claims.iat === 'number' && claims.iat - skew > nowSec) throw unauth();
    if (typeof claims.sub !== 'string' || !claims.sub) throw unauth();
    if (o.nonce !== undefined && claims.nonce !== o.nonce) throw unauth();
    return claims;
  }
}
