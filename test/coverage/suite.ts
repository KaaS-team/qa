// Node 22 runs a folder passed to `node --test` as a module, so `node --test test/coverage/` loads this through
// package.json "main". It imports every coverage test; `npm test` finds the same files by their *.test.ts glob.
import './api.test.ts';
import './matrix.test.ts';
import './page-checks.test.ts';
import './visual.test.ts';
