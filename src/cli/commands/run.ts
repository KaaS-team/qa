/** kaas-qa run: run tests against a target URL, live or from the replay cache. Owned by Q1. */
import { defineCommand, notImplemented } from '../types.ts';

export default defineCommand({
  name: 'run',
  summary: 'Run tests against a target URL, live or from the replay cache.',
  owner: 'Q1',
  run: notImplemented('run', 'Q1'),
});
