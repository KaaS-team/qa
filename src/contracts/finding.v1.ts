// Generated from schemas/finding.v1.json by scripts/gen-contracts.ts. Do not edit.

/** One problem any testing mode found: a failed flow, a fuzz crash, a slow endpoint, a visual change, a scan alert. Every mode writes findings in this shape, so issues, digests and the web app read one list. */
export type FindingV1 = {
  schema: "finding.v1";
  id: string;
  run_id: string;
  mode: FindingMode;
  /** What broke, in the mode's own words, such as server-error, schema-mismatch, threshold, visual-change, wcag or zap-alert. */
  kind: string;
  severity: "info" | "minor" | "major" | "critical";
  /** One plain sentence, safe to show the customer. Never holds a secret. */
  title: string;
  detail?: string;
  /** Stable key for deduplication across runs: the same problem keeps the same fingerprint. */
  fingerprint: string;
  location?: FindingLocation;
  evidence_refs: Array<string>;
  /** Absent means open. */
  status?: "open" | "resolved" | "ignored";
  /** The model trace behind this finding, when a model judged it. */
  trace_id?: string;
};

/** The testing mode that produced the finding. */
export type FindingMode = "web" | "mobile" | "api" | "load" | "visual" | "a11y" | "security" | "llm-eval" | "voice";

export type FindingLocation = {
  url?: string;
  /** Method and path, such as POST /orders. */
  endpoint?: string;
  /** Mobile screen or app activity. */
  screen?: string;
  test_id?: string;
  step?: number;
};
