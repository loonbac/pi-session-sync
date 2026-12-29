import type http from "node:http";
import type { ControlRequestFrame, ControlResponseFrame } from "../shared/types.js";

export type InboxDispatchErrorCode = "not_connected" | "timeout" | "write_failed" | "rejected";

export class InboxDispatchError extends Error {
  readonly code: InboxDispatchErrorCode;

  constructor(code: InboxDispatchErrorCode, message?: string) {
    super(message ?? code);
    this.name = "InboxDispatchError";
    this.code = code;
  }
}

export interface SessionInboxOptions {
  /** Keepalive SSE comment interval in milliseconds (default 15s). */
  pingIntervalMs?: number;
  /** Default ack timeout in milliseconds (default 5s). */
  defaultTimeoutMs?: number;
  /** Notified whenever a session attaches or detaches its inbox stream. */
  onChange?: () => void;
}

export interface SessionInbox {
  attach(sessionId: string, req: http.IncomingMessage, res: http.ServerResponse): void;
  has(sessionId: string): boolean;
  dispatch(sessionId: string, frame: ControlRequestFrame, timeoutMs?: number): Promise<ControlResponseFrame>;
  ack(response: ControlResponseFrame): boolean;
  closeAll(): void;
}

interface PendingDispatch {
  sessionId: string;
  timer: NodeJS.Timeout;
  resolve: (response: ControlResponseFrame) => void;
  reject: (error: InboxDispatchError) => void;
}

const DEFAULT_PING_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_WRITABLE_BYTES = 2 * 1024 * 1024;

/**
 * Outbound SSE command inbox for remote Pi sessions.
 *
 * Remote hosts (e.g. nixos-pc) open `GET /inbox?sessionId=<id>` outbound to
 * the hub over Tailscale so no inbound port or SSH tunnel is required on the
 * remote machine. Commands are pushed as `event: command` SSE frames and
 * acknowledged via `POST /inbox/ack`.
 */
export function createSessionInbox(options: SessionInboxOptions = {}): SessionInbox {
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_MS;
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const streams = new Map<string, http.ServerResponse>();
  const pending = new Map<string, PendingDispatch>();
  let pingTimer: NodeJS.Timeout | null = null;

  const ensurePingTimer = (): void => {
    if (pingTimer || pingIntervalMs <= 0) return;
    pingTimer = setInterval(() => {
      if (streams.size === 0) {
        stopPingTimer();
        return;
      }
      for (const [sessionId, res] of [...streams.entries()]) {
        if (res.writableEnded || res.destroyed) {
          detach(sessionId, res);
          continue;
        }
        try {
          if (res.writableLength > MAX_WRITABLE_BYTES) {
            detach(sessionId, res);
            res.destroy();
            continue;
          }
          res.write(": ping\n\n");
        } catch {
          detach(sessionId, res);
          res.destroy();
        }
      }
    }, pingIntervalMs);
    pingTimer.unref?.();
  };

  const stopPingTimer = (): void => {
    if (!pingTimer) return;
    clearInterval(pingTimer);
    pingTimer = null;
  };

  const detach = (sessionId: string, res: http.ServerResponse): void => {
    if (streams.get(sessionId) !== res) return;
    streams.delete(sessionId);
    if (streams.size === 0) stopPingTimer();
    options.onChange?.();
  };

  return {
    attach(sessionId: string, req: http.IncomingMessage, res: http.ServerResponse): void {
      const existing = streams.get(sessionId);
      if (existing && existing !== res) {
        streams.delete(sessionId);
        existing.destroy();
      }
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no"
      });
      res.write("retry: 3000\n\n");
      res.write(": connected\n\n");
      streams.set(sessionId, res);
      ensurePingTimer();
      options.onChange?.();

      const cleanup = (): void => detach(sessionId, res);
      req.on("close", cleanup);
      req.on("error", cleanup);
      res.on("close", cleanup);
    },

    has(sessionId: string): boolean {
      const res = streams.get(sessionId);
      return Boolean(res && !res.writableEnded && !res.destroyed);
    },

    dispatch(
      sessionId: string,
      frame: ControlRequestFrame,
      timeoutMs = defaultTimeoutMs
    ): Promise<ControlResponseFrame> {
      const res = streams.get(sessionId);
      if (!res || res.writableEnded || res.destroyed) {
        return Promise.reject(new InboxDispatchError("not_connected", "Session inbox is not connected"));
      }
      if (res.writableLength > MAX_WRITABLE_BYTES) {
        detach(sessionId, res);
        res.destroy();
        return Promise.reject(new InboxDispatchError("write_failed", "Inbox stream stalled"));
      }
      return new Promise<ControlResponseFrame>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(frame.id);
          reject(new InboxDispatchError("timeout", `Inbox ack timed out for ${frame.command}`));
        }, timeoutMs);
        timer.unref?.();
        pending.set(frame.id, { sessionId, timer, resolve, reject });
        try {
          const payload = `event: command\ndata: ${JSON.stringify(frame)}\n\n`;
          // res.write() returning false signals normal backpressure (highWaterMark),
          // not a failed write; let the stream drain while the ack timeout bounds it.
          res.write(payload);
        } catch {
          clearTimeout(timer);
          pending.delete(frame.id);
          detach(sessionId, res);
          res.destroy();
          reject(new InboxDispatchError("write_failed", "Inbox stream write failed"));
        }
      });
    },

    ack(response: ControlResponseFrame): boolean {
      const entry = pending.get(response.id);
      if (!entry) return false;
      clearTimeout(entry.timer);
      pending.delete(response.id);
      if (response.ok) {
        entry.resolve(response);
      } else {
        entry.reject(new InboxDispatchError("rejected", response.error ?? "rejected"));
      }
      return true;
    },

    closeAll(): void {
      stopPingTimer();
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new InboxDispatchError("not_connected", "Hub shutting down"));
      }
      pending.clear();
      for (const [, res] of streams) {
        res.destroy();
      }
      streams.clear();
    }
  };
}
