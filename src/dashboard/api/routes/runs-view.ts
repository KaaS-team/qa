/**
 * GET /api/v1/runs/:id/view: one run as the web run detail page shows it (ticket B02). The run row from /runs,
 * each case with what broke and whether it has evidence, and the Langfuse trace link when tracing is configured.
 */
import { traceIdFor } from '../../../observe/index.ts';
import { loadConfig } from '../../../runner/run.ts';
import { notFound, type ApiRoute } from '../types.ts';
import { runRow } from './runs.ts';

/** `<host>/trace/<id>` opens the trace in Langfuse. Null unless the host is a plain http(s) URL. */
export function langfuseTraceUrl(host: string | undefined, traceId: string | undefined): string | null {
  if (!host || !traceId || !/^[A-Za-z0-9_-]+$/.test(traceId)) return null;
  let u: URL;
  try {
    u = new URL(host);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/trace/${traceId}`;
}

const route: ApiRoute = {
  method: 'GET',
  path: '/api/v1/runs/:id/view',
  scope: 'run.read',
  handler({ store, params }) {
    const run = store.run(params.id as string);
    if (!run) return notFound('Run');
    let host: string | undefined;
    try {
      host = loadConfig(store.root).observe?.langfuse?.host;
    } catch {
      host = undefined;
    }
    const traceId = run.trace_id ?? (host ? traceIdFor(run.id) : undefined);
    const messages = store.messages(run.id);
    return {
      body: {
        run: runRow(run),
        trace: { id: traceId ?? null, url: langfuseTraceUrl(host, traceId) },
        cases: run.cases.map((c) => {
          let evidence = false;
          try {
            evidence = store.evidence(run.id, c.test_id) !== undefined;
          } catch {
            evidence = false;
          }
          return {
            test_id: c.test_id,
            status: c.status,
            duration_ms: c.duration_ms ?? null,
            cache_hit: c.cache_hit ?? null,
            what_broke: c.status === 'failed' || c.status === 'error' ? (messages[c.test_id] ?? 'No detail was recorded.') : null,
            has_evidence: evidence,
          };
        }),
      },
    };
  },
};
export default route;
