/** Runs `*.qa.md` tests on a device with the web agent loop, and writes run.v1 with mode mobile plus a finding per failure. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FindingV1, RunV1 } from '../contracts/index.ts';
import { resolveTool } from '../modes/index.ts';
import { writeFindings } from '../modes/index.ts';
import type { CacheMode } from '../replay/index.ts';
import type { ModelClient } from '../runner/model.ts';
import { STATE_DIR, findTests, modelFromConfig, runTests } from '../runner/run.ts';
import type { Driver } from '../runner/types.ts';
import { launchMobileDriver } from './driver.ts';

export interface MobileRunOptions {
  cwd: string;
  paths: string[];
  device: string;
  app?: string;
  appId?: string;
  cacheMode?: CacheMode;
  model?: ModelClient;
  /** Defaults to the mobile-mcp binary from PATH or KAAS_QA_MOBILE_MCP_BIN. */
  launch?: (o: { device: string; app?: string; appId?: string }) => Promise<Driver>;
  now?: () => Date;
}

export interface MobileRunOutput {
  run: RunV1;
  messages: string[];
  findings: string[];
  blocking: string[];
}

export async function runMobile(o: MobileRunOptions): Promise<MobileRunOutput> {
  // Resolved before any test starts, so a missing tool is one clear error and not an error per test.
  const bin = o.launch ? undefined : resolveTool('mobile-mcp');
  const launch = o.launch ?? ((d) => launchMobileDriver(bin as string, d));
  const now = o.now ?? (() => new Date());
  const id = `run-${now().toISOString().replace(/\D/g, '').slice(0, 14)}`;
  const tests = findTests(o.paths, o.cwd);
  // run.v1 wants an http(s) target. The reserved .invalid host marks it as no real site.
  const target = `https://mobile.invalid/${encodeURIComponent(o.appId ?? o.device)}`;
  const out = await runTests(tests, {
    cwd: o.cwd,
    baseUrl: target,
    model: o.model ?? modelFromConfig(o.cwd),
    launch: () => launch({ device: o.device, ...(o.app ? { app: o.app } : {}), ...(o.appId ? { appId: o.appId } : {}) }),
    ...(o.cacheMode ? { cacheMode: o.cacheMode } : {}),
    now,
    runId: id,
  });
  const run: RunV1 = { ...out.run, mode: 'mobile' };
  const p = join(o.cwd, STATE_DIR, 'runs', `${run.id}.json`);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(run, null, 2) + '\n');
  const findings: FindingV1[] = run.cases
    .filter((c) => c.status !== 'passed')
    .map((c) => ({
      schema: 'finding.v1',
      id: `${run.id}-${c.test_id}`.replace(/[^A-Za-z0-9._-]/g, '_'),
      run_id: run.id,
      mode: 'mobile',
      kind: 'test-failed',
      severity: 'major',
      title: `Mobile test ${c.test_id} ${c.status}`,
      ...(out.messages.find((m) => m.startsWith(`${c.test_id}:`)) ? { detail: out.messages.find((m) => m.startsWith(`${c.test_id}:`)) as string } : {}),
      fingerprint: `mobile:${c.test_id}:${c.status}`,
      location: { test_id: c.test_id, screen: o.appId ?? o.device },
      evidence_refs: c.evidence_ref ? [c.evidence_ref] : [],
    }));
  const written = findings.length ? writeFindings(o.cwd, findings) : [];
  return { run, messages: out.messages, findings: written, blocking: out.blocking };
}
