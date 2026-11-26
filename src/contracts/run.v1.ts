// Generated from schemas/run.v1.json by scripts/gen-contracts.ts. Do not edit.

/** One run of a set of tests against one target. */
export type RunV1 = {
  schema: "run.v1";
  id: string;
  trigger: "pr" | "schedule" | "manual" | "mcp";
  target_url: string;
  commit: string;
  /** live calls the model, replay uses the cache and falls back to live, strict fails on a cache miss. */
  cache_mode: "live" | "replay" | "strict";
  /** ISO 8601 timestamp. */
  started_at: string;
  /** ISO 8601 timestamp, absent while running. */
  ended_at?: string;
  cases: Array<Case>;
};

export type Case = {
  test_id: string;
  status: "queued" | "running" | "passed" | "failed" | "skipped" | "error";
  duration_ms?: number;
  cache_hit?: boolean;
  /** Path of this case's evidence.v1 file. */
  evidence_ref?: string;
};
