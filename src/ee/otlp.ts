/**
 * OTLP/HTTP JSON export of the audit log: one log record per event, POSTed to `<endpoint>/v1/logs`
 * as an ExportLogsServiceRequest in the protobuf JSON mapping (OTLP 1.x). No SDK, no new dependency.
 */
import type { AuditEvent } from './contract.ts';

type AnyValue = { stringValue: string } | { intValue: string };
interface KeyValue { key: string; value: AnyValue }

const str = (key: string, value: string): KeyValue => ({ key, value: { stringValue: value } });

/** Severity numbers from the OTel log data model: INFO 9, WARN 13, ERROR 17. */
function severity(o: AuditEvent['outcome']): { n: number; text: string } {
  return o === 'allow' ? { n: 9, text: 'INFO' } : o === 'deny' ? { n: 13, text: 'WARN' } : { n: 17, text: 'ERROR' };
}

export function toOtlp(events: AuditEvent[], opts: { service?: string } = {}): object {
  return {
    resourceLogs: [
      {
        resource: { attributes: [str('service.name', opts.service ?? 'kaas-qa')] },
        scopeLogs: [
          {
            scope: { name: 'kaas-qa.audit' },
            logRecords: events.map((e) => {
              const ns = (BigInt(Date.parse(e.time)) * 1_000_000n).toString();
              const sev = severity(e.outcome);
              const attributes: KeyValue[] = [
                { key: 'kaas.audit.seq', value: { intValue: String(e.seq) } },
                str('kaas.audit.actor', e.actor),
                str('kaas.audit.action', e.action),
                str('kaas.audit.resource', e.resource),
                str('kaas.audit.outcome', e.outcome),
                str('kaas.audit.reason', e.reason ?? ''),
                str('kaas.audit.prev_hash', e.prev_hash),
                str('kaas.audit.hash', e.hash),
                ...Object.keys(e.data ?? {})
                  .sort()
                  .map((k) => str(`kaas.audit.data.${k}`, (e.data ?? {})[k] ?? '')),
              ];
              return { timeUnixNano: ns, observedTimeUnixNano: ns, severityNumber: sev.n, severityText: sev.text, body: { stringValue: `${e.action} ${e.outcome}` }, attributes };
            }),
          },
        ],
      },
    ],
  };
}

export interface OtlpExporterOptions {
  /** Collector base URL, such as https://collector.example:4318. */
  endpoint: string;
  headers?: Record<string, string>;
  service?: string;
  fetch?: typeof fetch;
}

/** Sends events it has not sent yet. A failed send leaves the cursor where it was, so the next flush retries. */
export class OtlpExporter {
  private sent = 0;
  private readonly o: OtlpExporterOptions;

  constructor(o: OtlpExporterOptions) {
    this.o = o;
  }

  get lastSeq(): number {
    return this.sent;
  }

  async flush(events: AuditEvent[]): Promise<number> {
    const fresh = events.filter((e) => e.seq > this.sent);
    if (fresh.length === 0) return 0;
    const f = this.o.fetch ?? fetch;
    const res = await f(`${this.o.endpoint.replace(/\/+$/, '')}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.o.headers },
      body: JSON.stringify(toOtlp(fresh, { service: this.o.service })),
    });
    if (!res.ok) throw new Error(`OTLP export failed: HTTP ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { partialSuccess?: { rejectedLogRecords?: string | number } };
    if (Number(body.partialSuccess?.rejectedLogRecords ?? 0) > 0) throw new Error(`OTLP export rejected ${body.partialSuccess?.rejectedLogRecords} records`);
    this.sent = fresh[fresh.length - 1]?.seq ?? this.sent;
    return fresh.length;
  }
}
