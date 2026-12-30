import { createConnection, type Socket } from "node:net";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { ControlCommand, ControlRequestFrame, ControlResponseFrame } from "../shared/types.js";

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

export interface LivePresenceRecord {
  sessionId: string;
  endpoint: string;
  createdAt: number;
}

/**
 * Validates and reads one presence record file, verifying its socket is alive.
 * Any broken JSON, non-socket or missing file returns null silently.
 */
export function readLivePresenceRecord(presenceDir: string, filename: string): LivePresenceRecord | null {
  if (!filename.endsWith(".json")) return null;
  try {
    const parsed = JSON.parse(readFileSync(join(presenceDir, filename), "utf8")) as Record<string, unknown>;
    const keys = Object.keys(parsed);
    if (keys.length !== 4 || parsed.version !== 1) return null;
    if (typeof parsed.sessionId !== "string" || !SESSION_ID_PATTERN.test(parsed.sessionId)) return null;
    if (typeof parsed.endpoint !== "string" || typeof parsed.createdAt !== "number" || !Number.isFinite(parsed.createdAt)) return null;
    const stat = statSync(parsed.endpoint);
    if (!stat.isSocket()) return null;
    return {
      sessionId: parsed.sessionId,
      endpoint: parsed.endpoint,
      createdAt: parsed.createdAt
    };
  } catch {
    return null;
  }
}

/**
 * The live record for a session, or null when it is not open.
 *
 * Records outlive sessions — a closed session leaves its file behind — so only
 * a record whose endpoint is a live socket counts. When several are live, the
 * newest wins: it belongs to the current activation.
 */
export function findLivePresenceRecord(presenceDir: string, sessionId: string): LivePresenceRecord | null {
  if (!SESSION_ID_PATTERN.test(sessionId)) return null;
  let files: string[];
  try {
    files = readdirSync(presenceDir);
  } catch {
    return null;
  }
  let best: LivePresenceRecord | null = null;
  for (const file of files) {
    if (!file.startsWith(`${sessionId}.`) || !file.endsWith(".json")) continue;
    const record = readLivePresenceRecord(presenceDir, file);
    if (record && record.sessionId === sessionId) {
      if (!best || record.createdAt > best.createdAt) {
        best = record;
      }
    }
  }
  return best;
}

/**
 * Scan a presence directory and collect the newest live record per session.
 */
export function listLivePresenceRecords(presenceDir: string): Map<string, LivePresenceRecord> {
  const result = new Map<string, LivePresenceRecord>();
  let files: string[];
  try {
    files = readdirSync(presenceDir);
  } catch {
    return result;
  }
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const record = readLivePresenceRecord(presenceDir, file);
    if (!record) continue;
    const existing = result.get(record.sessionId);
    if (!existing || record.createdAt > existing.createdAt) {
      result.set(record.sessionId, record);
    }
  }
  return result;
}

function liveRecord(presenceDir: string, sessionId: string): LivePresenceRecord | null {
  return findLivePresenceRecord(presenceDir, sessionId);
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

export type ControlErrorCode = "no_socket" | "timeout" | "invalid_frame" | "rejected";

export class ControlError extends Error {
  readonly code: ControlErrorCode;
  constructor(code: ControlErrorCode, detail?: string) {
    super(`the control command failed: ${code}${detail ? ` (${detail})` : ""}`);
    this.name = "ControlError";
    this.code = code;
  }
}

export interface ControlResult {
  id: string;
  ok: true;
}

function isControlResponse(value: unknown, id: string): value is ControlResponseFrame {
  if (typeof value !== "object" || value === null) return false;
  const reply = value as Record<string, unknown>;
  return (
    reply.version === 1 &&
    reply.kind === "control-result" &&
    reply.id === id &&
    typeof reply.ok === "boolean"
  );
}

/**
 * A control command travels on its OWN socket: the gentle-agents transport
 * accepts only `{ kind: "notification" }`, so nothing else fits through it.
 * The session opens that channel and publishes its endpoint; here we speak its
 * protocol — one JSONL request out, one `control-result` back — and translate
 * every failure into a code the caller can act on instead of a bare rejection.
 */
export function forwardControl(
  endpoint: string,
  command: ControlCommand,
  options: {
    timeoutMs?: number;
    model?: { provider: string; id: string };
    image?: { mediaType: string; data: string; text?: string };
    text?: string;
    thinkingLevel?: string;
  } = {}
): Promise<ControlResult> {
  const timeoutMs = options.timeoutMs ?? 5000;
  return new Promise<ControlResult>((resolve, reject) => {
    const id = randomBytes(16).toString("hex");
    const request: ControlRequestFrame = {
      version: 1,
      kind: "control",
      id,
      command,
      ...(options.model ? { model: options.model } : {}),
      ...(options.thinkingLevel ? { thinkingLevel: options.thinkingLevel } : {}),
      ...(options.image ? { image: options.image } : {}),
      ...(options.text ? { text: options.text } : {})
    };
    let socket: Socket | null = null;
    let buffer = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const fail = (code: ControlErrorCode): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        // Un socket ya muerto no cambia el resultado.
      }
      reject(new ControlError(code));
    };

    const succeed = (): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        // Idem: el resultado ya está decidido.
      }
      resolve({ id, ok: true });
    };

    try {
      socket = createConnection(endpoint);
    } catch {
      reject(new ControlError("no_socket"));
      return;
    }

    timer = setTimeout(() => fail("timeout"), timeoutMs);

    socket.once("connect", () => {
      socket?.write(`${JSON.stringify(request)}\n`);
    });

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      let reply: unknown;
      try {
        reply = JSON.parse(buffer.slice(0, newline));
      } catch {
        fail("invalid_frame");
        return;
      }
      if (!isControlResponse(reply, id)) {
        fail("invalid_frame");
        return;
      }
      if (!reply.ok) {
        fail("rejected");
        return;
      }
      succeed();
    });

    socket.once("error", () => fail("no_socket"));
    socket.once("close", () => fail("no_socket"));
  });
}
