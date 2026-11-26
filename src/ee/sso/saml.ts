/**
 * SAML 2.0 Web Browser SSO, the service provider's assertion consumer side: verifies a base64
 * SAMLResponse posted to the ACS URL and returns the asserted subject.
 *
 * What it enforces: an enveloped XML signature (exclusive c14n; RSA-SHA256/384/512 or ECDSA-SHA256)
 * from a certificate the operator configured, never one carried in the message; the signature must
 * cover the Response or the single Assertion it reads from, and no element id may repeat, so a
 * wrapped or duplicated assertion is refused; status, issuer, destination, audience, recipient,
 * InResponseTo and the validity window; and an assertion id is accepted once. DOCTYPE is refused.
 */
import { createHash, createPublicKey, timingSafeEqual, verify, X509Certificate, type KeyObject } from 'node:crypto';
import { ContractError, REASON } from '../contract.ts';
import { attr, canonicalize, elementChildren, parseXml, textOf, type XNode } from './xml.ts';

const NS = {
  samlp: 'urn:oasis:names:tc:SAML:2.0:protocol',
  saml: 'urn:oasis:names:tc:SAML:2.0:assertion',
  ds: 'http://www.w3.org/2000/09/xmldsig#',
};
const ALG = {
  excC14n: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  enveloped: 'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
  digests: { 'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256', 'http://www.w3.org/2001/04/xmldsig-more#sha384': 'sha384', 'http://www.w3.org/2001/04/xmlenc#sha512': 'sha512' } as Record<string, string>,
  sigs: {
    'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256': { hash: 'sha256', ec: false },
    'http://www.w3.org/2001/04/xmldsig-more#rsa-sha384': { hash: 'sha384', ec: false },
    'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512': { hash: 'sha512', ec: false },
    'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256': { hash: 'sha256', ec: true },
  } as Record<string, { hash: string; ec: boolean }>,
};
const SUCCESS = 'urn:oasis:names:tc:SAML:2.0:status:Success';
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer';

export interface SamlConfig {
  /** The IdP's entity id; the Issuer of the response and assertion must equal it. */
  idpEntityId: string;
  /** PEM certificates (or public keys) whose private half may sign. Several allow key rotation. */
  idpCertificates: string[];
  /** This service provider's entity id; the assertion's Audience must name it. */
  spEntityId: string;
  /** The ACS URL the response was posted to; Destination and Recipient must equal it. */
  acsUrl: string;
  /** Accept a response with no InResponseTo. Off by default: only responses to our own requests. */
  allowIdpInitiated?: boolean;
  skewSec?: number;
  now?: () => number;
}

export interface SamlSubject { nameId: string; attributes: Record<string, string[]>; sessionIndex?: string; assertionId: string }

const bad = () => new ContractError(REASON.identityUnauthenticated);
const eqText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const child = (n: XNode, ns: string, local: string): XNode | undefined => elementChildren(n).find((c) => c.ns === ns && c.local === local);
const children = (n: XNode, ns: string, local: string): XNode[] => elementChildren(n).filter((c) => c.ns === ns && c.local === local);
const all = (n: XNode, out: XNode[] = []): XNode[] => {
  out.push(n);
  for (const c of elementChildren(n)) all(c, out);
  return out;
};

function keyOf(pem: string): KeyObject {
  try {
    return new X509Certificate(pem).publicKey;
  } catch {
    return createPublicKey(pem);
  }
}

export class SamlVerifier {
  private readonly c: SamlConfig;
  private readonly keys: KeyObject[];
  private readonly seen = new Map<string, number>();
  /** Request ids we issued, for InResponseTo. */
  private readonly pending = new Map<string, number>();

  constructor(c: SamlConfig) {
    this.c = c;
    this.keys = c.idpCertificates.map(keyOf);
    if (this.keys.length === 0) throw new Error('SAML needs at least one IdP certificate');
  }

  private now(): number {
    return (this.c.now ?? Date.now)();
  }

  /** Remember a request id so its response, and only that, is accepted once. */
  expectResponseTo(requestId: string, ttlMs = 10 * 60_000): void {
    this.pending.set(requestId, this.now() + ttlMs);
  }

  /** Verifies a base64 SAMLResponse. Throws ErrUnauthenticated, with no detail from the message, when anything is wrong. */
  verify(samlResponseB64: string): SamlSubject {
    try {
      return this.verifyInner(samlResponseB64);
    } catch (e) {
      if (e instanceof ContractError) throw e;
      throw bad();
    }
  }

  private verifyInner(b64: string): SamlSubject {
    if (b64.length > 2_000_000) throw bad();
    const root = parseXml(Buffer.from(b64, 'base64').toString('utf8'));
    if (root.ns !== NS.samlp || root.local !== 'Response') throw bad();
    const nodes = all(root);

    // An element id may appear once, so a signature cannot vouch for one element while another is read.
    const ids = new Set<string>();
    for (const n of nodes) {
      const id = attr(n, 'ID');
      if (id === undefined) continue;
      if (ids.has(id)) throw bad();
      ids.add(id);
    }

    const assertions = children(root, NS.saml, 'Assertion');
    if (assertions.length !== 1 || children(root, NS.saml, 'EncryptedAssertion').length) throw bad();
    const assertion = assertions[0] as XNode;
    // Only these two elements may be signed targets, and each Signature must be their direct child.
    const sigs = nodes.filter((n) => n.ns === NS.ds && n.local === 'Signature');
    const covered = new Set<XNode>();
    for (const s of sigs) {
      const target = s.parent;
      if (target !== root && target !== assertion) throw bad();
      this.verifySignature(s, target);
      covered.add(target);
    }
    if (!covered.has(root) && !covered.has(assertion)) throw bad();

    const now = this.now();
    const skew = (this.c.skewSec ?? 60) * 1000;
    const status = child(child(root, NS.samlp, 'Status') ?? root, NS.samlp, 'StatusCode');
    if (!status || attr(status, 'Value') !== SUCCESS) throw bad();
    const dest = attr(root, 'Destination');
    if (dest !== undefined && dest !== this.c.acsUrl) throw bad();
    const rIssuer = child(root, NS.saml, 'Issuer');
    if (rIssuer && textOf(rIssuer).trim() !== this.c.idpEntityId) throw bad();
    const aIssuer = child(assertion, NS.saml, 'Issuer');
    if (!aIssuer || textOf(aIssuer).trim() !== this.c.idpEntityId) throw bad();

    const subject = child(assertion, NS.saml, 'Subject');
    const nameIdNode = subject && child(subject, NS.saml, 'NameID');
    const nameId = nameIdNode ? textOf(nameIdNode).trim() : '';
    if (!nameId) throw bad();
    const confirmations = subject ? children(subject, NS.saml, 'SubjectConfirmation').filter((c) => attr(c, 'Method') === BEARER) : [];
    const inResponseTo = attr(root, 'InResponseTo');
    let confirmed = false;
    for (const sc of confirmations) {
      const d = child(sc, NS.saml, 'SubjectConfirmationData');
      if (!d || attr(d, 'Recipient') !== this.c.acsUrl) continue;
      const nooa = attr(d, 'NotOnOrAfter');
      if (!nooa || Date.parse(nooa) + skew <= now) continue;
      const irt = attr(d, 'InResponseTo');
      if (irt !== undefined && irt !== inResponseTo) continue;
      confirmed = true;
    }
    if (!confirmed) throw bad();

    this.checkRequest(inResponseTo, now);

    const cond = child(assertion, NS.saml, 'Conditions');
    if (!cond) throw bad();
    const nb = attr(cond, 'NotBefore');
    const na = attr(cond, 'NotOnOrAfter');
    if ((nb && Date.parse(nb) - skew > now) || !na || Date.parse(na) + skew <= now) throw bad();
    const audiences = children(cond, NS.saml, 'AudienceRestriction');
    if (audiences.length === 0 || !audiences.every((r) => children(r, NS.saml, 'Audience').some((a) => textOf(a).trim() === this.c.spEntityId))) throw bad();
    if (children(cond, NS.saml, 'OneTimeUse').length > 1) throw bad();

    const assertionId = attr(assertion, 'ID');
    if (!assertionId) throw bad();
    for (const [k, until] of this.seen) if (until <= now) this.seen.delete(k);
    if (this.seen.has(assertionId)) throw bad();
    this.seen.set(assertionId, Date.parse(na) + skew);

    const attributes: Record<string, string[]> = {};
    for (const st of children(assertion, NS.saml, 'AttributeStatement')) {
      for (const a of children(st, NS.saml, 'Attribute')) {
        const name = attr(a, 'Name');
        if (name) (attributes[name] ??= []).push(...children(a, NS.saml, 'AttributeValue').map((v) => textOf(v).trim()));
      }
    }
    const authn = child(assertion, NS.saml, 'AuthnStatement');
    return { nameId, attributes, sessionIndex: authn ? attr(authn, 'SessionIndex') : undefined, assertionId };
  }

  private checkRequest(inResponseTo: string | undefined, now: number): void {
    if (inResponseTo === undefined) {
      if (!this.c.allowIdpInitiated) throw bad();
      return;
    }
    const until = this.pending.get(inResponseTo);
    this.pending.delete(inResponseTo);
    if (until === undefined || until <= now) throw bad();
  }

  /** Checks one enveloped Signature over `target`. */
  private verifySignature(sig: XNode, target: XNode): void {
    const signedInfo = child(sig, NS.ds, 'SignedInfo');
    const sigValue = child(sig, NS.ds, 'SignatureValue');
    if (!signedInfo || !sigValue) throw bad();
    const canon = child(signedInfo, NS.ds, 'CanonicalizationMethod');
    if (!canon || attr(canon, 'Algorithm') !== ALG.excC14n) throw bad();
    const method = ALG.sigs[attr(child(signedInfo, NS.ds, 'SignatureMethod') ?? signedInfo, 'Algorithm') ?? ''];
    if (!method) throw bad();
    const refs = children(signedInfo, NS.ds, 'Reference');
    if (refs.length !== 1) throw bad();
    const ref = refs[0] as XNode;
    if (attr(ref, 'URI') !== `#${attr(target, 'ID')}` || !attr(target, 'ID')) throw bad();

    let inclusive: string[] = [];
    const transforms = children(child(ref, NS.ds, 'Transforms') ?? ref, NS.ds, 'Transform');
    const algs = transforms.map((t) => attr(t, 'Algorithm'));
    if (algs.length === 0 || algs.length > 2 || !algs.includes(ALG.enveloped) || !algs.includes(ALG.excC14n) || algs.some((a) => a !== ALG.enveloped && a !== ALG.excC14n)) throw bad();
    for (const t of transforms) {
      const inc = child(t, 'http://www.w3.org/2001/10/xml-exc-c14n#', 'InclusiveNamespaces');
      if (inc) inclusive = (attr(inc, 'PrefixList') ?? '').split(/\s+/).filter(Boolean).map((p) => (p === '#default' ? '' : p));
    }
    const digestAlg = ALG.digests[attr(child(ref, NS.ds, 'DigestMethod') ?? ref, 'Algorithm') ?? ''];
    if (!digestAlg) throw bad();
    const want = textOf(child(ref, NS.ds, 'DigestValue') ?? ref).replace(/\s+/g, '');
    const got = createHash(digestAlg).update(canonicalize(target, sig, inclusive), 'utf8').digest('base64');
    if (!want || !eqText(got, want)) throw bad();

    const data = Buffer.from(canonicalize(signedInfo, undefined, []), 'utf8');
    const value = Buffer.from(textOf(sigValue).replace(/\s+/g, ''), 'base64');
    const ok = this.keys.some((key) => {
      try {
        return verify(method.hash, data, method.ec ? { key, dsaEncoding: 'ieee-p1363' } : key, value);
      } catch {
        return false;
      }
    });
    if (!ok) throw bad();
  }
}
