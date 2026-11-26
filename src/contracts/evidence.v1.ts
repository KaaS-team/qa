// Generated from schemas/evidence.v1.json by scripts/gen-contracts.ts. Do not edit.

/** The evidence bundle for one case of one run. */
export type EvidenceV1 = {
  schema: "evidence.v1";
  run_id: string;
  test_id: string;
  trace_path?: string;
  video_path?: string;
  steps: Array<StepEvidence>;
};

export type StepEvidence = {
  index: number;
  text: string;
  screenshot_path?: string;
  dom_snapshot_ref?: string;
  /** ISO 8601 timestamp. */
  started_at: string;
  duration_ms: number;
  console: Array<ConsoleEntry>;
  network: Array<NetworkEntry>;
};

export type ConsoleEntry = {
  level: "log" | "info" | "warn" | "error" | "debug";
  text: string;
  ts?: string;
};

export type NetworkEntry = {
  method: string;
  url: string;
  status?: number;
  duration_ms?: number;
  /** True when headers or bodies were scrubbed before storage. */
  redacted: boolean;
};
