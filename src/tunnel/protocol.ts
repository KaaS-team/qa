/** Relay protocol. One JSON text message per WebSocket frame. The tunnel client always dials out. */
export interface ReadyMsg {
  type: 'ready';
  id: string;
  /** Path prefix on the relay that reaches this tunnel, for example /t/ab12. */
  path: string;
}
export interface ReqMsg {
  type: 'req';
  rid: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  /** base64 */
  body: string;
}
export interface ResMsg {
  type: 'res';
  rid: number;
  status: number;
  headers: Record<string, string>;
  /** base64 */
  body: string;
}
export interface ErrMsg {
  type: 'err';
  rid: number;
  message: string;
}
export type Msg = ReadyMsg | ReqMsg | ResMsg | ErrMsg;

export function parseMsg(text: string): Msg | undefined {
  try {
    const m = JSON.parse(text) as Msg;
    return m && typeof m === 'object' && typeof m.type === 'string' ? m : undefined;
  } catch {
    return undefined;
  }
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length']);
export function cleanHeaders(h: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined && !HOP.has(k.toLowerCase())) out[k] = Array.isArray(v) ? v.join(', ') : v;
  return out;
}
