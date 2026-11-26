/**
 * Builds the enterprise guard from `.kaas-qa/ee/config.json`. No file, no guard: the dashboard and
 * MCP server stay the local, single-user ones. Secrets are never in the file: the OIDC client secret
 * is read from the environment variable the file names, and the SCIM token is stored as a hash.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuditLog } from './audit.ts';
import { Budget } from './budget.ts';
import type { GroupMapping } from './identity.ts';
import { IdentityStore } from './identity.ts';
import { EeGuard } from './guard.ts';
import { OtlpExporter } from './otlp.ts';
import { compilePolicy } from './policy.ts';
import type { BudgetLimit, PolicyFile } from './contract.ts';
import { scimHandler } from './scim.ts';
import { OidcClient } from './sso/oidc.ts';
import { SamlVerifier } from './sso/saml.ts';

export interface EeConfig {
  org: string;
  team?: string;
  repo?: string;
  factory?: string;
  groups?: Record<string, GroupMapping>;
  scim?: { tokenSha256: string; baseUrl?: string };
  oidc?: { issuer: string; clientId: string; clientSecretEnv?: string; redirectUri: string; scopes?: string[] };
  saml?: { idpEntityId: string; idpCertificateFiles: string[]; spEntityId: string; acsUrl: string; ssoUrl?: string; allowIdpInitiated?: boolean };
  /** Policy layer files (JSON, PolicyFile shape), org first, relative to the ee folder. Their budgets become the caps. */
  policy?: string[];
  runReserveUsd?: number;
  otlp?: { endpoint: string; headers?: Record<string, string>; intervalSec?: number };
  secureCookie?: boolean;
}

export const eeDir = (root: string): string => join(root, '.kaas-qa', 'ee');

export function readConfig(root: string): EeConfig | undefined {
  const path = join(eeDir(root), 'config.json');
  if (!existsSync(path)) return undefined;
  const c = JSON.parse(readFileSync(path, 'utf8')) as EeConfig;
  if (typeof c.org !== 'string' || !c.org) throw new Error(`${path}: org is required`);
  return c;
}

export function buildGuard(root: string, c: EeConfig, log: (line: string) => void = () => {}, env: NodeJS.ProcessEnv = process.env): EeGuard {
  if (typeof c.org !== 'string' || !c.org) throw new Error('ee config: org is required');
  const dir = eeDir(root);
  const oidc = c.oidc && new OidcClient({ issuer: c.oidc.issuer, clientId: c.oidc.clientId, clientSecret: c.oidc.clientSecretEnv ? env[c.oidc.clientSecretEnv] : undefined, redirectUri: c.oidc.redirectUri, scopes: c.oidc.scopes });
  const saml = c.saml && new SamlVerifier({ idpEntityId: c.saml.idpEntityId, idpCertificates: c.saml.idpCertificateFiles.map((f) => readFileSync(join(dir, f), 'utf8')), spEntityId: c.saml.spEntityId, acsUrl: c.saml.acsUrl, allowIdpInitiated: c.saml.allowIdpInitiated });
  const identity = new IdentityStore({
    org: c.org,
    groupMap: c.groups,
    dir,
    verifyOidc: oidc ? (t) => oidc.verifyIdToken(t) : undefined,
    verifySaml: saml ? async (r) => saml.verify(r) : undefined,
  });
  const audit = new AuditLog({ path: join(dir, 'audit.jsonl') });

  let limits: BudgetLimit[] = [];
  if (c.policy?.length) limits = compilePolicy(...c.policy.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PolicyFile)).budgets();
  const spentPath = join(dir, 'budget.json');
  let budget: Budget | undefined;
  if (limits.length) {
    budget = Budget.fromPolicy(limits, undefined, (snap) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${spentPath}.tmp`, `${JSON.stringify(snap)}\n`, { mode: 0o600 });
      renameSync(`${spentPath}.tmp`, spentPath);
    });
    if (existsSync(spentPath)) budget.restore(JSON.parse(readFileSync(spentPath, 'utf8')) as ReturnType<Budget['snapshot']>);
  }

  if (c.otlp) {
    const ex = new OtlpExporter({ endpoint: c.otlp.endpoint, headers: c.otlp.headers });
    const timer = setInterval(() => ex.flush(audit.all()).catch((e: unknown) => log(`ee: OTLP export failed: ${e instanceof Error ? e.message : String(e)}`)), (c.otlp.intervalSec ?? 30) * 1000);
    timer.unref();
  }

  return new EeGuard({
    identity,
    audit,
    team: c.team,
    repo: c.repo,
    factory: c.factory,
    budget,
    runReserveUsd: c.runReserveUsd,
    scim: c.scim ? scimHandler({ identity, audit, tokenSha256: c.scim.tokenSha256, baseUrl: c.scim.baseUrl }) : undefined,
    oidc,
    saml,
    samlSsoUrl: c.saml?.ssoUrl,
    samlIssuer: c.saml?.spEntityId,
    secureCookie: c.secureCookie,
  });
}

/** The guard for a workspace, or undefined when it has no enterprise config. */
export function loadGuard(root: string, log?: (line: string) => void): EeGuard | undefined {
  const c = readConfig(root);
  return c ? buildGuard(root, c, log) : undefined;
}
