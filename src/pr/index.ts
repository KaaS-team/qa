/** Q5 PR: maps a diff to affected flows and writes verdict.v1. */
export { classifyDiff, changedFiles, isDocFile, isTestFile } from './diff.ts';
export { mapDiffToFlows } from './map.ts';
export { computeOutcome, computeRisk, buildChecklist } from './risk.ts';
export { buildVerdict } from './verdict.ts';
export { checkTitle, postGithubCheck, postGitlabStatus, renderSummary } from './checks.ts';
export { runPr, type PrOptions } from './run.ts';
