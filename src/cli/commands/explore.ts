/** kaas-qa explore: crawl the app and write its knowledge graph. Owned by Q3. */
import { parseArgs } from 'node:util';
import { explore } from '../../explore/index.ts';
import { defineCommand } from '../types.ts';

const USAGE = 'usage: kaas-qa explore --url <base> [--login <profile>] [--budget <pages>]';

export default defineCommand({
  name: 'explore',
  summary: 'Crawl the app and write its knowledge graph.',
  owner: 'Q3',
  usage: USAGE,
  async run(ctx) {
    let values;
    try {
      ({ values } = parseArgs({
        args: ctx.argv,
        options: { url: { type: 'string' }, login: { type: 'string' }, budget: { type: 'string' } },
        strict: true,
      }));
    } catch (e) {
      ctx.err(`kaas-qa explore: ${(e as Error).message}`);
      ctx.err(USAGE);
      return 1;
    }
    if (!values.url) {
      ctx.err(USAGE);
      return 1;
    }
    const budget = values.budget === undefined ? 25 : Number(values.budget);
    if (!Number.isInteger(budget) || budget < 1) {
      ctx.err('kaas-qa explore: --budget must be a whole number of pages, 1 or more');
      return 1;
    }
    try {
      new URL(values.url);
    } catch {
      ctx.err('kaas-qa explore: --url must be a full URL such as https://app.example.com');
      return 1;
    }
    try {
      const r = await explore({ url: values.url, login: values.login, budget, cwd: ctx.cwd });
      ctx.out(`Explored ${r.knowledge.routes.length} routes, ${r.knowledge.features.length} features, ${r.drafts.length} draft tests.`);
      if (r.truncated) ctx.out('The page budget was reached. Raise --budget to see more.');
      for (const f of r.files) ctx.out(`  ${f}`);
      return 0;
    } catch {
      ctx.err('kaas-qa explore: could not explore the app. Check the URL and that the app is reachable.');
      return 1;
    }
  },
});
