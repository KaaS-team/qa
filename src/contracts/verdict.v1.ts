// Generated from schemas/verdict.v1.json by scripts/gen-contracts.ts. Do not edit.

/** The verdict for one pull request, scoped to the flows its diff reaches. */
export type VerdictV1 = {
  schema: "verdict.v1";
  run_id: string;
  pr: PullRequest;
  verdict: "pass" | "fail" | "unverified" | "skipped";
  affected_flows: Array<string>;
  reasons: Array<Reason>;
  evidence_refs: Array<string>;
  for_agent: ForAgent;
  /** The check headline: every reached flow passed, some reached flows went untested, a bug was found, or nothing could be tested. */
  outcome?: "fully-verified" | "partially-verified" | "bugs-found" | "cant-verify";
  /** How risky the diff is, posted as the qa:risk label. */
  risk?: "low" | "medium" | "high" | "unknown";
};

export type PullRequest = {
  repo: string;
  number: number;
  head_sha: string;
  base_sha: string;
};

export type Reason = {
  flow: string;
  test_id?: string;
  message: string;
};

/** What a coding agent needs to reproduce and fix the failure. */
export type ForAgent = {
  summary: string;
  repro_steps: Array<string>;
  failing_tests: Array<string>;
  repro_command?: string;
  suspected_files?: Array<string>;
  failing_step?: string;
  expected?: string;
  actual?: string;
  evidence_links?: Array<string>;
};
