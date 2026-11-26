#!/usr/bin/env node
/** The kaas-qa executable. Everything else lives in ./main.ts so tests can call main() directly. */
import { main } from './main.ts';

process.exitCode = await main(process.argv.slice(2));
