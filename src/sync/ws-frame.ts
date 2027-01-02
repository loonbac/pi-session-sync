import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_CLIENT_PAYLOAD_BYTES = 64 * 1024;
const MAX_CLIENT_FRAGMENTS = 64;

export interface ServerWebSocket {
  readonly closed: boolean;
  sendText(text: string): boolean;
  sendBinary(data: Buffer): boolean;
  close(code?: number): void;
  onText(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
  onDrain(listener: () => void): void;
}

export function computeWebSocketAccept(key: string): string {
  return createHash("sha1").update(key + WS_GUID).digest("base64");
}

export function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen = 4;
  else if (len > 0xffff) headerLen = 10;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = len;
  } else if (len <= 0xffff) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(frame, headerLen);
  return frame;
}

export function acceptWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer = Buffer.alloc(0),
  protocol?: string
): ServerWebSocket | null {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || !key.trim()) {
    return null;
  }
  const accept = computeWebSocketAccept(key.trim());
  const protocolHeader = protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : "";
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      protocolHeader +
      "\r\n"
  );

  let isClosed = false;
  let rxBuffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragmentedChunks: Buffer[] | null = null;
  let fragmentedBytes = 0;
  let fragmentedOpcode = 0;

  const textListeners: Array<(text: string) => void> = [];
  const closeListeners: Array<() => void> = [];
  const drainListeners: Array<() => void> = [];

  const finishClose = () => {
    if (isClosed) return;
    isClosed = true;
    for (const fn of closeListeners) {
      try {
        fn();
      } catch {
        // Ignore listener errors during teardown.
      }
    }
  };

  const writeRaw = (buf: Buffer): boolean => {
    if (isClosed || socket.destroyed || !socket.writable) return false;
    return socket.write(buf);
  };

  const sendCloseFrame = (code = 1000) => {
    if (isClosed) return;
    if (!socket.destroyed && socket.writable) {
      const body = Buffer.allocUnsafe(2);
      body.writeUInt16BE(code, 0);
      const frame = encodeServerFrame(0x8, body);
      const destroyTimer = setTimeout(() => {
        if (!socket.destroyed) socket.destroy();
      }, 50);
      destroyTimer.unref();
      socket.end(frame, () => {
        clearTimeout(destroyTimer);
        if (!socket.destroyed) socket.destroy();
      });
    } else if (!socket.destroyed) {
      socket.destroy();
    }
    finishClose();
  };

  const parseBuffer = () => {
    while (rxBuffer.length >= 2 && !isClosed) {
      const b0 = rxBuffer[0]!;
      const b1 = rxBuffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (rxBuffer.length < 4) return;
        payloadLen = rxBuffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (rxBuffer.length < 10) return;
        const bigLen = rxBuffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_CLIENT_PAYLOAD_BYTES)) {
          sendCloseFrame(1009);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_CLIENT_PAYLOAD_BYTES) {
        sendCloseFrame(1009);
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (rxBuffer.length < offset + maskLen + payloadLen) return;

      const payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const mask0 = rxBuffer[offset]!;
        const mask1 = rxBuffer[offset + 1]!;
        const mask2 = rxBuffer[offset + 2]!;
        const mask3 = rxBuffer[offset + 3]!;
        const mask = [mask0, mask1, mask2, mask3];
        const dataStart = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = rxBuffer[dataStart + i]! ^ mask[i & 3]!;
        }
      } else {
        rxBuffer.copy(payload, 0, offset, offset + payloadLen);
      }

      rxBuffer = rxBuffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        sendCloseFrame(1000);
        return;
      }
      if (opcode === 0x9) {
        writeRaw(encodeServerFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) {
            const text = payload.toString("utf8");
            for (const fn of textListeners) fn(text);
          }
        } else {
          fragmentedOpcode = opcode;
          fragmentedChunks = [payload];
          fragmentedBytes = payload.length;
        }
      } else if (opcode === 0x0 && fragmentedChunks) {
        fragmentedChunks.push(payload);
        fragmentedBytes += payload.length;
        if (fragmentedChunks.length > MAX_CLIENT_FRAGMENTS || fragmentedBytes > MAX_CLIENT_PAYLOAD_BYTES) {
          sendCloseFrame(1009);
          return;
        }
        if (fin) {
          const full = Buffer.concat(fragmentedChunks);
          const op = fragmentedOpcode;
          fragmentedChunks = null;
          fragmentedBytes = 0;
          fragmentedOpcode = 0;
          if (op === 0x1) {
            const text = full.toString("utf8");
            for (const fn of textListeners) fn(text);
          }
        }
      }
    }
  };

  socket.on("data", (chunk: Buffer) => {
    rxBuffer = rxBuffer.length > 0 ? Buffer.concat([rxBuffer, chunk]) : chunk;
    parseBuffer();
  });
  socket.on("drain", () => {
    for (const fn of drainListeners) fn();
  });
  socket.on("close", finishClose);
  socket.on("end", () => {
    if (!socket.destroyed) socket.end();
    finishClose();
  });
  socket.on("error", finishClose);

  if (rxBuffer.length > 0) parseBuffer();

  return {
    get closed() {
      return isClosed;
    },
    sendText(text: string): boolean {
      return writeRaw(encodeServerFrame(0x1, Buffer.from(text, "utf8")));
    },
    sendBinary(data: Buffer): boolean {
      return writeRaw(encodeServerFrame(0x2, data));
    },
    close(code = 1000): void {
      sendCloseFrame(code);
    },
    onText(listener: (text: string) => void): void {
      textListeners.push(listener);
    },
    onClose(listener: () => void): void {
      closeListeners.push(listener);
    },
    onDrain(listener: () => void): void {
      drainListeners.push(listener);
    }
  };
}
