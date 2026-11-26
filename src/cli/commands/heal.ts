/** kaas-qa heal: repair specs whose selectors or steps drifted. Owned by Q4. */
import { defineCommand, notImplemented } from '../types.ts';

export default defineCommand({
  name: 'heal',
  summary: 'Repair specs whose selectors or steps drifted.',
  owner: 'Q4',
  run: notImplemented('heal', 'Q4'),
});
