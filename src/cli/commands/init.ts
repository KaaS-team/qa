/** kaas-qa init: add kaas-qa config and a first plain-English test to this repo. Owned by Q1. */
import { defineCommand, notImplemented } from '../types.ts';

export default defineCommand({
  name: 'init',
  summary: 'Add kaas-qa config and a first plain-English test to this repo.',
  owner: 'Q1',
  mcpExempt: 'scaffolds files in the local repo; an agent runs it once through the shell',
  run: notImplemented('init', 'Q1'),
});
