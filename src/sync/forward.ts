import { createConnection, type Socket } from "node:net";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export type ForwardErrorCode =
  | "not_found"
  | "empty"
  | "too_large"
  | "connect_timeout"
  | "ack_timeout"
  | "remote_rejected"
  | "invalid_ack"
  | "io_error";

export class ForwardError extends Error {
  readonly code: ForwardErrorCode;
  constructor(code: ForwardErrorCode, detail?: string) {
    super(`forwarding the message failed: ${code}${detail ? ` (${detail})` : ""}`);
    this.name = "ForwardError";
    this.code = code;
  }
}

export interface ForwardOptions {
  presenceDir?: string;
  sessionId: string;
  message: string;
  senderId?: string;
  connectTimeoutMs?: number;
  ackTimeoutMs?: number;
}

export interface ForwardResult {
  id: string;
  accepted: true;
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAX_MESSAGE_CHARS = 8192;
const MAX_FRAME_BYTES = 65536;

/** Where this machine keeps its session presence records. */
export function defaultPresenceDirectory(home: string = homedir()): string {
  return join(home, ".pi", "agent", "gentle-agents", "transport", "presence");
}

interface PresenceRecord {
  endpoint: string;
  createdAt: number;
}

/**
 * The live record for a session, or null when it is not open.
 *
 * Records outlive sessions — a closed session leaves its file behind — so only
 * a record whose endpoint is a live socket counts. When several are live, the
 * newest wins: it belongs to the current activation.
 */
function liveRecord(presenceDir: string, sessionId: string): PresenceRecord | null {
  if (!SESSION_ID_PATTERN.test(sessionId)) return null;
  let files: string[];
  try {
    files = readdirSync(presenceDir);
  } catch {
    return null;
  }
  let best: PresenceRecord | null = null;
  for (const file of files) {
    if (!file.startsWith(`${sessionId}.`) || !file.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(presenceDir, file), "utf8")) as Record<string, unknown>;
      const keys = Object.keys(parsed);
      if (keys.length !== 4 || parsed.version !== 1) continue;
      if (parsed.sessionId !== sessionId) continue;
      if (typeof parsed.endpoint !== "string" || typeof parsed.createdAt !== "number") continue;
      const stat = statSync(parsed.endpoint);
      if (!stat.isSocket()) continue;
      if (!best || parsed.createdAt > best.createdAt) {
        best = { endpoint: parsed.endpoint, createdAt: parsed.createdAt };
      }
    } catch {
      // A broken or stale record is not a live session.
    }
  }
  return best;
}

/**
 * Deliver one message to a live session, exactly as its listener expects it.
 *
 * The frame is the transport's own shape — one JSON line, same keys, same
 * version — so the receiving session cannot tell the daemon apart from another
 * session, and its accept/duplicate/timeout answers settle the send the same
 * way. Anything the session answers with `accepted: false` surfaces as
 * `remote_rejected` instead of pretending delivery.
 */
export function forwardMessage(options: ForwardOptions): Promise<ForwardResult> {
  const { sessionId, message } = options;
  const senderId = options.senderId ?? "pi-sync-daemon";
  const connectTimeoutMs = options.connectTimeoutMs ?? 500;
  const ackTimeoutMs = options.ackTimeoutMs ?? 2000;

  if (typeof message !== "string" || message.length === 0) {
    return Promise.reject(new ForwardError("empty"));
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return Promise.reject(new ForwardError("too_large"));
  }

  const presenceDir = options.presenceDir ?? defaultPresenceDirectory();
  const record = liveRecord(presenceDir, sessionId);
  if (!record) return Promise.reject(new ForwardError("not_found"));

  const id = randomBytes(16).toString("hex");
  const line = `${JSON.stringify({
    version: 1,
    kind: "notification",
    id,
    senderSessionId: senderId,
    recipientSessionId: sessionId,
    message
  })}\n`;
  if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) {
    return Promise.reject(new ForwardError("too_large"));
  }

  return new Promise<ForwardResult>((resolve, reject) => {
    let socket: Socket;
    try {
      socket = createConnection(record.endpoint);
    } catch {
      reject(new ForwardError("io_error"));
      return;
    }
    let settled = false;
    const settle = (error?: ForwardError, result?: ForwardResult): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(result!);
    };
    const connectTimer = setTimeout(() => settle(new ForwardError("connect_timeout")), connectTimeoutMs);
    const ackTimerHolder: { timer?: NodeJS.Timeout } = {};
    socket.once("connect", () => {
      clearTimeout(connectTimer);
      ackTimerHolder.timer = setTimeout(() => settle(new ForwardError("ack_timeout")), ackTimeoutMs);
      socket.write(line);
    });
    let buffer = "";
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        const ack = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>;
        if (ack.version !== 1 || ack.kind !== "ack" || ack.id !== id || typeof ack.accepted !== "boolean") {
          settle(new ForwardError("invalid_ack"));
          return;
        }
        if (ack.accepted === true) settle(undefined, { id, accepted: true });
        else settle(new ForwardError("remote_rejected", typeof ack.error === "string" ? ack.error : undefined));
      } catch {
        settle(new ForwardError("invalid_ack"));
      }
    });
    socket.once("error", () => {
      clearTimeout(connectTimer);
      if (ackTimerHolder.timer) clearTimeout(ackTimerHolder.timer);
      settle(new ForwardError("io_error"));
    });
    socket.once("close", () => {
      clearTimeout(connectTimer);
      if (ackTimerHolder.timer) clearTimeout(ackTimerHolder.timer);
      settle(new ForwardError("io_error"));
    });
  });
}
