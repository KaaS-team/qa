import assert from 'node:assert/strict';
import { createHash, createHmac, createSign, generateKeyPairSync, sign as nodeSign, constants, type KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { OidcClient } from '../src/ee/sso/oidc.ts';
import { SamlVerifier } from '../src/ee/sso/saml.ts';
import { canonicalize, elementChildren, parseXml, type XNode } from '../src/ee/sso/xml.ts';

const NOW = Date.parse('2026-11-26T10:00:00Z');
const b64u = (v: string | Buffer) => Buffer.from(v).toString('base64url');

// OIDC

const ISS = 'https://idp.example';
const CLIENT = 'kaas-qa-client';
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });

function jwt(header: object, claims: object, key: KeyObject | undefined, alg = 'RS256'): string {
  const data = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  if (!key) return `${data}.`;
  const sig = alg === 'ES256' ? nodeSign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }) : alg === 'PS256' ? nodeSign('sha256', Buffer.from(data), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }) : nodeSign('sha256', Buffer.from(data), key);
  return `${data}.${b64u(sig)}`;
}

interface Idp { fetch: typeof fetch; calls: string[]; codes: Map<string, { challenge: string; nonce: string; claims: object }>; jwks: { keys: object[] } }

function idp(): Idp {
  const jwks = { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa1', use: 'sig', alg: 'RS256' }, { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsaps', use: 'sig', alg: 'PS256' }, { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec1', use: 'sig', alg: 'ES256' }] };
  const calls: string[] = [];
  const codes = new Map<string, { challenge: string; nonce: string; claims: object }>();
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    if (u === `${ISS}/.well-known/openid-configuration`) return json({ issuer: ISS, authorization_endpoint: `${ISS}/authorize`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
    if (u === `${ISS}/jwks`) return json(jwks);
    if (u === `${ISS}/token`) {
      const form = new URLSearchParams(String(init?.body));
      const c = codes.get(form.get('code') ?? '');
      if (!c || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return json({ error: 'invalid_grant' }, 400);
      codes.delete(form.get('code') ?? '');
      return json({ id_token: jwt({ alg: 'RS256', kid: 'rsa1' }, { iss: ISS, aud: CLIENT, sub: 'sub-1', iat: NOW / 1000, exp: NOW / 1000 + 600, nonce: c.nonce, ...c.claims }, rsa.privateKey) });
    }
    return new Response('no', { status: 404 });
  }) as typeof fetch;
  return { fetch: f, calls, codes, jwks };
}

const client = (i: Idp) => new OidcClient({ issuer: ISS, clientId: CLIENT, redirectUri: 'https://qa.example/auth/callback', fetch: i.fetch, now: () => NOW });
const claims = (over: object = {}) => ({ iss: ISS, aud: CLIENT, sub: 'sub-1', iat: NOW / 1000, exp: NOW / 1000 + 600, ...over });

test('oidc: authorization request carries a PKCE S256 challenge and the code exchange proves the verifier', async () => {
  const i = idp();
  const c = client(i);
  const r = await c.authorizationRequest();
  const u = new URL(r.url);
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('state'), r.state);
  assert.equal(u.searchParams.get('nonce'), r.nonce);
  assert.equal(u.searchParams.get('code_challenge'), createHash('sha256').update(r.codeVerifier).digest('base64url'));
  i.codes.set('code-1', { challenge: u.searchParams.get('code_challenge') as string, nonce: r.nonce, claims: { email: 'a@acme.test' } });
  const out = await c.exchange('code-1', { codeVerifier: r.codeVerifier, nonce: r.nonce });
  assert.equal(out.claims.sub, 'sub-1');
  assert.equal(out.claims.email, 'a@acme.test');
  // A wrong verifier is refused by the IdP, so the exchange fails.
  i.codes.set('code-2', { challenge: u.searchParams.get('code_challenge') as string, nonce: r.nonce, claims: {} });
  await assert.rejects(c.exchange('code-2', { codeVerifier: 'x'.repeat(43), nonce: r.nonce }), /identity.unauthenticated/);
});

test('oidc: verifies RS256, ES256 and PS256, and rejects every bad token', async () => {
  const i = idp();
  const c = client(i);
  assert.equal((await c.verifyIdToken(jwt({ alg: 'RS256', kid: 'rsa1' }, claims(), rsa.privateKey))).sub, 'sub-1');
  assert.equal((await c.verifyIdToken(jwt({ alg: 'ES256', kid: 'ec1' }, claims(), ec.privateKey, 'ES256'))).sub, 'sub-1');
  const bad: [string, string][] = [
    ['alg none', jwt({ alg: 'none', kid: 'rsa1' }, claims(), undefined)],
    ['HS256 keyed with the public key', `${b64u(JSON.stringify({ alg: 'HS256', kid: 'rsa1' }))}.${b64u(JSON.stringify(claims()))}.${b64u(createHmac('sha256', rsa.publicKey.export({ type: 'spki', format: 'pem' })).update('x').digest())}`],
    ['signed by another key', jwt({ alg: 'RS256', kid: 'rsa1' }, claims(), other.privateKey)],
    ['unknown kid', jwt({ alg: 'RS256', kid: 'nope' }, claims(), rsa.privateKey)],
    ['alg does not match the key type', jwt({ alg: 'ES256', kid: 'rsa1' }, claims(), rsa.privateKey, 'ES256')],
    ['wrong issuer', jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ iss: 'https://evil.example' }), rsa.privateKey)],
    ['wrong audience', jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ aud: 'someone-else' }), rsa.privateKey)],
    ['audience list without azp', jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ aud: [CLIENT, 'other'] }), rsa.privateKey)],
    ['expired', jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ exp: NOW / 1000 - 3600 }), rsa.privateKey)],
    ['not yet valid', jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ nbf: NOW / 1000 + 3600 }), rsa.privateKey)],
    ['no subject', jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ sub: '' }), rsa.privateKey)],
    ['garbage', 'a.b'],
  ];
  for (const [name, t] of bad) await assert.rejects(c.verifyIdToken(t), /identity.unauthenticated/, name);
  const tampered = jwt({ alg: 'RS256', kid: 'rsa1' }, claims(), rsa.privateKey).split('.');
  tampered[1] = b64u(JSON.stringify(claims({ sub: 'admin' })));
  await assert.rejects(c.verifyIdToken(tampered.join('.')), /identity.unauthenticated/);
  await assert.rejects(c.verifyIdToken(jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ nonce: 'a' }), rsa.privateKey), { nonce: 'b' }), /identity.unauthenticated/);
  assert.ok((await c.verifyIdToken(jwt({ alg: 'RS256', kid: 'rsa1' }, claims({ nonce: 'a' }), rsa.privateKey), { nonce: 'a' })).sub);
  const ps = jwt({ alg: 'PS256', kid: 'rsaps' }, claims(), rsa.privateKey, 'PS256');
  assert.equal((await c.verifyIdToken(ps)).sub, 'sub-1');
});

test('oidc: an error never contains the token, and JWKS refetch for an unknown kid is rate limited', async () => {
  const i = idp();
  const c = client(i);
  const t = jwt({ alg: 'RS256', kid: 'zzz' }, claims(), rsa.privateKey);
  await assert.rejects(c.verifyIdToken(t), (e: Error) => !e.message.includes(t.slice(10, 40)));
  await assert.rejects(c.verifyIdToken(t));
  assert.equal(i.calls.filter((u) => u.endsWith('/jwks')).length, 1);
});

// SAML

const SP = 'https://qa.example/saml/metadata';
const ACS = 'https://qa.example/auth/saml/acs';
const IDP = 'https://idp.example/saml';
const idpKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const idpPem = idpKey.publicKey.export({ type: 'spki', format: 'pem' }) as string;

function iso(ms: number) {
  return new Date(ms).toISOString();
}

interface Build {
  sign?: 'assertion' | 'response' | 'none';
  key?: KeyObject;
  nameId?: string;
  audience?: string;
  recipient?: string;
  notOnOrAfter?: number;
  inResponseTo?: string;
  issuer?: string;
  assertionId?: string;
  extraAssertion?: boolean;
  mutate?: (xml: string) => string;
}

function signed(xml: string, targetId: string, key: KeyObject): string {
  // Digest of the target with the Signature left out, then a SignedInfo over it, then the signature.
  const doc = parseXml(xml);
  const find = (n: XNode): XNode | undefined => (n.attrs.some((a) => a.local === 'ID' && a.value === targetId) ? n : elementChildren(n).map(find).find(Boolean));
  const target = find(doc) as XNode;
  const digest = createHash('sha256').update(canonicalize(target)).digest('base64');
  const sigXml = (value: string) => `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:SignedInfo><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/><ds:Reference URI="#${targetId}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/><ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/></ds:Transforms><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo><ds:SignatureValue>${value}</ds:SignatureValue></ds:Signature>`;
  // The Signature goes right after the target's Issuer, as SAML profiles place it.
  const at = xml.indexOf('</saml:Issuer>', xml.indexOf(`ID="${targetId}"`)) + '</saml:Issuer>'.length;
  const withSig = (v: string) => xml.slice(0, at) + sigXml(v) + xml.slice(at);
  const parsed = parseXml(withSig('PLACEHOLDER'));
  const walk = (n: XNode): XNode | undefined => (n.local === 'SignedInfo' ? n : elementChildren(n).map(walk).find(Boolean));
  const si = canonicalize(walk(parsed) as XNode);
  const s = createSign('sha256').update(si).sign(key).toString('base64');
  return withSig(s);
}

function samlResponse(b: Build = {}): string {
  const key = b.key ?? idpKey.privateKey;
  const aid = b.assertionId ?? '_a1';
  const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${aid}" Version="2.0" IssueInstant="${iso(NOW)}"><saml:Issuer>${b.issuer ?? IDP}</saml:Issuer><saml:Subject><saml:NameID>${b.nameId ?? 'alice@acme.test'}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData Recipient="${b.recipient ?? ACS}" NotOnOrAfter="${iso(b.notOnOrAfter ?? NOW + 300_000)}" InResponseTo="${b.inResponseTo ?? '_req1'}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${iso(NOW - 60_000)}" NotOnOrAfter="${iso(b.notOnOrAfter ?? NOW + 300_000)}"><saml:AudienceRestriction><saml:Audience>${b.audience ?? SP}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement SessionIndex="s1" AuthnInstant="${iso(NOW)}"/><saml:AttributeStatement><saml:Attribute Name="groups"><saml:AttributeValue>qa-admins</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`;
  const open = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r1" Version="2.0" IssueInstant="${iso(NOW)}" Destination="${ACS}" InResponseTo="${b.inResponseTo ?? '_req1'}"><saml:Issuer>${IDP}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>`;
  let xml = `${open}${assertion}</samlp:Response>`;
  if (b.sign !== 'none' && b.sign !== 'response') xml = signed(xml, aid, key);
  if (b.sign === 'response') xml = signed(xml, '_r1', key);
  if (b.extraAssertion) xml = xml.replace('</samlp:Response>', `${assertion.replace(aid, '_evil').replace(b.nameId ?? 'alice@acme.test', 'admin@acme.test')}</samlp:Response>`);
  if (b.mutate) xml = b.mutate(xml);
  return Buffer.from(xml).toString('base64');
}

function verifier(over: Partial<ConstructorParameters<typeof SamlVerifier>[0]> = {}, req = '_req1') {
  const v = new SamlVerifier({ idpEntityId: IDP, idpCertificates: [idpPem], spEntityId: SP, acsUrl: ACS, now: () => NOW, ...over });
  if (req) v.expectResponseTo(req);
  return v;
}

test('saml: a signed assertion verifies and yields subject and attributes', () => {
  const who = verifier().verify(samlResponse());
  assert.equal(who.nameId, 'alice@acme.test');
  assert.deepEqual(who.attributes['groups'], ['qa-admins']);
  assert.equal(who.sessionIndex, 's1');
});

test('saml: a signature over the response verifies too', () => {
  assert.equal(verifier().verify(samlResponse({ sign: 'response' })).nameId, 'alice@acme.test');
});

test('saml: refuses everything that is not exactly right', () => {
  const cases: [string, string, Parameters<typeof verifier>[0]?][] = [
    ['unsigned', samlResponse({ sign: 'none' })],
    ['signed by another key', samlResponse({ key: other.privateKey })],
    ['subject changed after signing', samlResponse({ mutate: (x) => x.replace('alice@acme.test', 'admin@acme.test') })],
    ['attribute changed after signing', samlResponse({ mutate: (x) => x.replace('qa-admins', 'owners') })],
    ['a second, unsigned assertion (wrapping)', samlResponse({ extraAssertion: true })],
    ['wrong audience', samlResponse({ audience: 'https://other.example' })],
    ['wrong recipient', samlResponse({ recipient: 'https://evil.example/acs' })],
    ['expired', samlResponse({ notOnOrAfter: NOW - 3_600_000 })],
    ['wrong issuer', samlResponse({ issuer: 'https://evil.example' })],
    ['a DOCTYPE', samlResponse({ mutate: (x) => `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "b">]>${x}` })],
    ['an unknown request id', samlResponse({ inResponseTo: '_unknown' })],
    ['not base64 xml', 'AAAA'],
    ['status not success', samlResponse({ mutate: (x) => x.replace('status:Success', 'status:Requester') })],
    ['a different destination', samlResponse({ mutate: (x) => x.replace(`Destination="${ACS}"`, 'Destination="https://evil.example/acs"') })],
    ['an id used twice', samlResponse({ mutate: (x) => x.replace('ID="_r1"', 'ID="_a1"') })],
  ];
  for (const [name, b64] of cases) {
    assert.throws(() => verifier().verify(b64), /identity.unauthenticated/, name);
  }
});

test('saml: an assertion is accepted once, a comment in the name does not split it, idp-initiated is opt-in', () => {
  const v = verifier();
  const r = samlResponse();
  v.verify(r);
  v.expectResponseTo('_req1');
  assert.throws(() => v.verify(r), /identity.unauthenticated/, 'replay');
  // A comment inside the signed NameID is dropped before hashing, so the value read is the value signed.
  const c = samlResponse({ nameId: 'alice@acme.test', mutate: (x) => x.replace('alice@acme.test', 'alice@acme.test<!-- x -->') });
  assert.equal(verifier().verify(c).nameId, 'alice@acme.test');
  // No InResponseTo anywhere is an IdP-initiated response, refused unless allowed.
  const strip = (x: string) => x.replace(/ InResponseTo="_req1"/g, '');
  assert.throws(() => verifier().verify(samlResponse({ sign: 'none', mutate: strip })), /identity.unauthenticated/);
});

test('xml: exclusive canonicalization of the spec shapes', () => {
  const n = parseXml('<a:r xmlns:a="urn:a" xmlns:b="urn:b" z="1" b:y="2" a="3"><a:c>t &amp; &lt;x&gt;</a:c><e/></a:r>');
  assert.equal(canonicalize(n), '<a:r xmlns:a="urn:a" xmlns:b="urn:b" a="3" z="1" b:y="2"><a:c>t &amp; &lt;x&gt;</a:c><e></e></a:r>');
  const m = parseXml('<r xmlns:unused="urn:u" xmlns="urn:d"><c xmlns:p="urn:p" p:k="v"/></r>');
  assert.equal(canonicalize(m), '<r xmlns="urn:d"><c xmlns:p="urn:p" p:k="v"></c></r>');
  assert.throws(() => parseXml('<!DOCTYPE x><x/>'));
  assert.throws(() => parseXml('<a><b></a>'));
});
