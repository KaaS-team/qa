// Generated from schemas/test.v1.json by scripts/gen-contracts.ts. Do not edit.

/** A markdown test file after parsing: plain-English steps the compiler turns into a Playwright spec. */
export type TestV1 = {
  schema: "test.v1";
  /** Stable id, also the spec file name. */
  id: string;
  title: string;
  /** The user flow this test covers, used to scope PR verdicts. */
  flow: string;
  /** Repo-relative path of the markdown file. */
  source: string;
  preconditions: Array<string>;
  steps: Array<Step>;
  expectations: Array<string>;
  tags: Array<string>;
  /** Login persona id from knowledge.v1. */
  persona?: string;
  locale?: string;
  /** Named test data sets the steps refer to. */
  data_refs: Array<string>;
};

export type Step = {
  /** The step in plain English. */
  text: string;
  data_ref?: string;
};
