import type { ControlRequestFrame, ControlResponseFrame } from "../shared/types.js";

export type InboxClientState = "idle" | "connecting" | "connected" | "reconnecting" | "closed";

export interface InboxClientOptions {
  sessionId: string;
  baseUrl: string;
  authHeaders: () => Promise<Record<string, string>>;
  onCommand: (frame: ControlRequestFrame) => Promise<ControlResponseFrame>;
  /** Initial reconnect delay in milliseconds (doubles up to 10s). */
  reconnectMs?: number;
}

export interface InboxClient {
  stop(): void;
  getState(): InboxClientState;
}

const DEFAULT_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 10_000;
const ACK_TIMEOUT_MS = 4_000;

function isControlRequestFrame(value: unknown): value is ControlRequestFrame {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 1 &&
    rec.kind === "control" &&
    typeof rec.id === "string" &&
    rec.id.length > 0 &&
    typeof rec.command === "string"
  );
}

/**
 * Outbound SSE inbox client for remote Pi sessions.
 *
 * Maintains one persistent `GET /inbox?sessionId=<id>` stream to the sync hub,
 * dispatches incoming `event: command` frames to `onCommand`, and acknowledges
 * each frame with `POST /inbox/ack`. Reconnects automatically with bounded
 * exponential backoff until `stop()` is called.
 */
export function startInboxClient(options: InboxClientOptions): InboxClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const initialDelay = Math.max(10, options.reconnectMs ?? DEFAULT_RECONNECT_MS);
  let state: InboxClientState = "idle";
  let controller: AbortController | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let delayMs = initialDelay;

  const isClosed = (): boolean => state === "closed";

  const scheduleReconnect = (): void => {
    if (isClosed()) return;
    state = "reconnecting";
    if (reconnectTimer) clearTimeout(reconnectTimer);
    const wait = delayMs;
    delayMs = Math.min(MAX_RECONNECT_MS, delayMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, wait);
    reconnectTimer.unref?.();
  };

  const sendAck = async (frame: ControlResponseFrame): Promise<void> => {
    try {
      const headers = await options.authHeaders();
      await fetch(`${baseUrl}/inbox/ack`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(frame),
        signal: AbortSignal.timeout(ACK_TIMEOUT_MS)
      });
    } catch {
      // Best-effort ack; hub will time out cleanly if unreachable.
    }
  };

  const handleEvent = (eventName: string, dataLines: string[]): void => {
    if (eventName !== "command" || dataLines.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }
    if (!isControlRequestFrame(parsed)) return;
    void Promise.resolve()
      .then(() => options.onCommand(parsed))
      .then(
        (response) => sendAck(response),
        (err: unknown) =>
          sendAck({
            version: 1,
            kind: "control-result",
            id: parsed.id,
            ok: false,
            error: err instanceof Error ? err.message : "command_failed"
          })
      );
  };

  const connect = async (): Promise<void> => {
    if (isClosed()) return;
    state = "connecting";
    controller = new AbortController();
    try {
      const headers = await options.authHeaders();
      const url = `${baseUrl}/inbox?sessionId=${encodeURIComponent(options.sessionId)}`;
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "text/event-stream", ...headers },
        signal: controller.signal
      });
      if (!response.ok || !response.body) {
        scheduleReconnect();
        return;
      }
      if (isClosed()) return;
      state = "connected";
      delayMs = initialDelay;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let currentEvent = "message";
      let currentData: string[] = [];

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
          buffer = buffer.slice(newlineIdx + 1);
          if (line === "") {
            if (currentData.length > 0) {
              handleEvent(currentEvent, currentData);
            }
            currentEvent = "message";
            currentData = [];
          } else if (line.startsWith("event:")) {
            currentEvent = line.slice("event:".length).trim();
          } else if (line.startsWith("data:")) {
            currentData.push(line.slice("data:".length).trimStart());
          }
          newlineIdx = buffer.indexOf("\n");
        }
      }
    } catch {
      // Aborted or network failure; reconnect unless closed.
    } finally {
      controller = null;
      if (!isClosed()) {
        scheduleReconnect();
      }
    }
  };

  void connect();

  return {
    stop(): void {
      state = "closed";
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (controller) {
        controller.abort();
        controller = null;
      }
    },
    getState(): InboxClientState {
      return state;
    }
  };
}
