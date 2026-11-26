/** kaas-qa dashboard: serve the local dashboard for runs and evidence. Owned by Q12. */
import { defineCommand, notImplemented } from '../types.ts';

export default defineCommand({
  name: 'dashboard',
  summary: 'Serve the local dashboard for runs and evidence.',
  owner: 'Q12',
  mcpExempt: 'serves a web UI for people; agents read the same data through the run and verdict tools',
  run: notImplemented('dashboard', 'Q12'),
});
