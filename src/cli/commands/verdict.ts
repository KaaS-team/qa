/** kaas-qa verdict: compute the PR verdict for the flows a diff reaches. Owned by Q5. */
import { defineCommand, notImplemented } from '../types.ts';

export default defineCommand({
  name: 'verdict',
  summary: 'Compute the PR verdict for the flows a diff reaches.',
  owner: 'Q5',
  run: notImplemented('verdict', 'Q5'),
});
