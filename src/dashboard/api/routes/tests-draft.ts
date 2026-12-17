import type { ApiRoute } from '../types.ts';
import { draftFromChat, existingTest, knowledgeOf, MAX_MESSAGES, suggest, testsOf } from './tests.ts';

/**
 * The draft `*.qa.md` for a chat: `?from=<card id>&say=...&say=...&id=...`. The page keeps the conversation and asks
 * again after each message, so this is pure over the store. The answer holds the draft and the diff to approve.
 */
const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/tests/draft',
  scope: 'run.read',
  handler({ store, query }) {
    const knowledge = knowledgeOf(store);
    const from = query.get('from') ?? '';
    const suggestion = from ? suggest(knowledge, testsOf(store)).find((s) => s.id === from) : undefined;
    if (from && !suggestion) return { status: 404, body: { error: 'Suggestion not found' } };
    const messages = query.getAll('say');
    if (messages.length > MAX_MESSAGES) return { status: 400, body: { error: `A chat holds at most ${MAX_MESSAGES} messages. Start a new draft.` } };
    const draft = draftFromChat({
      messages,
      suggestion,
      knowledge,
      id: query.get('id') ?? undefined,
      existing: (id) => existingTest(store, id),
    });
    return { body: { draft } };
  },
};
export default route;
