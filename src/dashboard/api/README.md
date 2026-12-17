# JSON API v1

The dashboard server answers `/api/v1/*` with JSON. It is read only: any other method gets 405.

## Adding a route

Add one file to `routes/`. Nothing else is edited; `index.ts` discovers every file there.

```ts
import type { ApiRoute } from '../types.ts';

const route: ApiRoute = {
  method: 'GET',                      // only GET today
  path: '/api/v1/runs/:id',           // `:name` matches one path segment
  scope: 'run.read',                  // or 'settings.write'
  handler({ store, params, query }) { // pure over the store
    return { body: { ... } };         // optional status, default 200
  },
};
export default route;
```

- `scope` is required. With enterprise controls on, the guard asks for that action before the handler runs: `run.read` for data any signed-in viewer sees, `settings.write` for project settings. Without a guard the API is the local, loopback one, like the HTML dashboard.
- An unauthenticated call gets 401 and an unauthorized one 403, both audited by the guard.
- Return `notFound('Thing')` for a missing record.
- Never put a secret in a body. Store secret refs only.

## Routes

`/runs`, `/runs/:id`, `/cases`, `/findings` (`?run=`), `/issues` (`?status=`), `/coverage`, `/knowledge`, `/schedules`, `/settings`.
