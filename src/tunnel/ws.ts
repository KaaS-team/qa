/** A small RFC 6455 codec: enough for the relay's text messages. No extensions, no compression. */
import { createHash, randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const MAX_MESSAGE = 16 * 1024 * 1024;

export function acceptKey(key: string): string {
  return createHash('sha1').update(key + GUID).digest('base64');
}

export function encodeFrame(text: string, mask: boolean, opcode = 1): Buffer {
  const payload = Buffer.from(text);
  const n = payload.length;
  const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | opcode;
  if (n < 126) head[1] = n;
  else if (n < 65536) {
    head[1] = 126;
    head.writeUInt16BE(n, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  if (!mask) return Buffer.concat([head, payload]);
  head[1] |= 0x80;
  const key = randomBytes(4);
  const masked = Buffer.from(payload);
  for (let i = 0; i < n; i++) masked[i] = (masked[i] as number) ^ (key[i % 4] as number);
  return Buffer.concat([head, key, masked]);
}

/** Reads frames from a socket and calls onMessage with each complete text message. */
export function readFrames(socket: Duplex, onMessage: (text: string) => void, onClose: () => void): void {
  let buf = Buffer.alloc(0);
  let parts: Buffer[] = [];
  let size = 0;
  socket.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] as number) & 0x80;
      const opcode = (buf[0] as number) & 0x0f;
      const masked = ((buf[1] as number) & 0x80) !== 0;
      let len = (buf[1] as number) & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) return void socket.destroy();
        len = Number(big);
        off = 10;
      }
      if (len > MAX_MESSAGE) return void socket.destroy();
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      const key = masked ? buf.subarray(off, off + 4) : undefined;
      const payload = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
      if (key) for (let i = 0; i < len; i++) payload[i] = (payload[i] as number) ^ (key[i % 4] as number);
      buf = buf.subarray(need);
      if (opcode === 8) {
        socket.end(encodeFrame('', false, 8));
        return;
      }
      if (opcode === 9) {
        socket.write(Buffer.from([0x8a, 0]));
        continue;
      }
      if (opcode === 10) continue;
      parts.push(payload);
      size += len;
      if (size > MAX_MESSAGE) return void socket.destroy();
      if (fin) {
        const text = Buffer.concat(parts).toString('utf8');
        parts = [];
        size = 0;
        onMessage(text);
      }
    }
  });
  socket.on('close', onClose);
  socket.on('error', () => socket.destroy());
}
