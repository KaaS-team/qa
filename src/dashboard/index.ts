/**
 * Q12 dashboard: a local web UI over runs, cases, issues, evidence, coverage, schedules and admin.
 * Server-rendered HTML on node:http with the KaaS ui CSS and no client script.
 */
export { createStore, changesTested, summarizeCases, type Schedule, type Store } from './data.ts';
export { route, handler, startDashboard, type DashboardOptions, type Reply } from './server.ts';
export { seedDemo } from './demo.ts';
