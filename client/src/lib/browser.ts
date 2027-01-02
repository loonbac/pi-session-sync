import { authHeaders } from "./auth-headers";

export interface BrowserViewport {
  width: number;
  height: number;
}

export interface BrowserTab {
  targetId: string;
  url: string;
  title: string;
  active: boolean;
}

export type BrowserConnectionState =
  | { kind: "disabled" }
  | { kind: "disconnected"; reason?: string }
  | { kind: "connecting" }
  | {
      kind: "live";
      targetId: string;
      url: string;
      title: string;
      viewport: BrowserViewport;
      tabs: BrowserTab[];
    }
  | { kind: "error"; message: string };

export interface BrowserStatusSnapshot {
  state: BrowserConnectionState;
  viewport: BrowserViewport;
  updatedAt: number;
}

export interface BrowserFramePayload {
  type: "frame";
  data: string;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
  timestamp: number;
}

export type BrowserNavigateAction =
  | { kind: "goto"; url: string }
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" };

export type BrowserInputEvent =
  | {
      kind: "mouse";
      eventType: "mousePressed" | "mouseReleased" | "mouseMoved";
      x: number;
      y: number;
      button?: "left" | "middle" | "right";
      clickCount?: number;
    }
  | {
      kind: "wheel";
      x: number;
      y: number;
      deltaX: number;
      deltaY: number;
    }
  | {
      kind: "key";
      eventType: "keyDown" | "keyUp";
      key: string;
      code?: string;
      text?: string;
      modifiers?: number;
    }
  | {
      kind: "text";
      text: string;
    };

export type BrowserTabAction =
  | { kind: "new"; url?: string }
  | { kind: "select"; targetId: string }
  | { kind: "close"; targetId: string };

/** Maps pointer coordinates inside a rendered element rect to remote CDP viewport pixels. */
export function mapClientPointToViewport(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  viewport: BrowserViewport
): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const ratioX = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const ratioY = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  return {
    x: Math.round(ratioX * viewport.width),
    y: Math.round(ratioY * viewport.height)
  };
}

export function extractSseBlocks(buffer: string): {
  events: Array<{ event: string; data: string }>;
  rest: string;
} {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: Array<{ event: string; data: string }> = [];
  for (const block of parts) {
    if (!block.trim() || block.startsWith(":")) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        event = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event, data: dataLines.join("\n") });
    }
  }
  return { events, rest };
}

async function postBrowserJson<T>(
  path: string,
  token: string,
  body: Record<string, unknown>
): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { ...authHeaders(token), "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const parsed = (await res.json()) as { message?: string; error?: string };
      message = parsed.message || parsed.error || message;
    } catch {
      // Keep status text fallback.
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export async function fetchBrowserStatus(token: string): Promise<BrowserStatusSnapshot> {
  const res = await fetch("/browser/status", { headers: authHeaders(token) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as BrowserStatusSnapshot;
}

export function navigateBrowser(
  token: string,
  action: BrowserNavigateAction
): Promise<BrowserStatusSnapshot> {
  return postBrowserJson<BrowserStatusSnapshot>("/browser/navigate", token, action);
}

export function sendBrowserInput(token: string, input: BrowserInputEvent): Promise<{ ok: boolean }> {
  return postBrowserJson<{ ok: boolean }>("/browser/input", token, input);
}

export function resizeBrowserViewport(
  token: string,
  viewport: BrowserViewport
): Promise<BrowserStatusSnapshot> {
  return postBrowserJson<BrowserStatusSnapshot>("/browser/viewport", token, {
    width: viewport.width,
    height: viewport.height
  });
}

export function manageBrowserTab(
  token: string,
  action: BrowserTabAction
): Promise<BrowserStatusSnapshot> {
  return postBrowserJson<BrowserStatusSnapshot>("/browser/tabs", token, action);
}

export interface BrowserSocketConnection {
  sendInput(input: BrowserInputEvent): boolean;
  sendViewport(viewport: BrowserViewport): boolean;
  close(): void;
}

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function buildBrowserWsProtocols(token: string): string[] {
  const trimmed = token.trim();
  return trimmed ? ["pi-sync-v1", `pi-sync-token.${encodeBase64Url(trimmed)}`] : ["pi-sync-v1"];
}

export function buildBrowserWsUrl(
  loc: { protocol: string; host: string } = window.location
): string {
  const wsProto = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${wsProto}//${loc.host}/browser/ws`;
}

export function connectBrowserSocket(
  token: string,
  handlers: {
    onOpen?: () => void;
    onStatus: (status: BrowserStatusSnapshot) => void;
    onFrameBlob: (blob: Blob) => void;
    onDisconnect: (reason: string) => void;
  },
  options: { connectTimeoutMs?: number } = {}
): BrowserSocketConnection {
  let closedByCaller = false;
  let disconnected = false;
  const connectTimeoutMs = options.connectTimeoutMs ?? 8000;
  const ws = new WebSocket(buildBrowserWsUrl(), buildBrowserWsProtocols(token));
  ws.binaryType = "blob";

  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  const clearConnectTimer = () => {
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  const notifyDisconnect = (reason: string) => {
    clearConnectTimer();
    if (closedByCaller || disconnected) return;
    disconnected = true;
    handlers.onDisconnect(reason);
  };

  if (connectTimeoutMs > 0) {
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (closedByCaller || disconnected || ws.readyState !== WebSocket.CONNECTING) return;
      try {
        ws.close();
      } catch {
        // Best-effort close on handshake timeout.
      }
      notifyDisconnect("Tiempo de espera agotado al conectar con el navegador");
    }, connectTimeoutMs);
  }

  ws.onopen = () => {
    clearConnectTimer();
    if (!closedByCaller && !disconnected) {
      handlers.onOpen?.();
    }
  };

  ws.onmessage = (event) => {
    if (closedByCaller || disconnected) return;
    if (event.data instanceof Blob) {
      handlers.onFrameBlob(event.data);
      return;
    }
    if (typeof event.data === "string") {
      try {
        const parsed = JSON.parse(event.data) as { type?: string; status?: BrowserStatusSnapshot };
        if (parsed.type === "status" && parsed.status) {
          handlers.onStatus(parsed.status);
        }
      } catch {
        // Ignore malformed control frame.
      }
    }
  };

  ws.onerror = () => {
    notifyDisconnect("Error de conexión con el navegador");
  };

  ws.onclose = () => {
    notifyDisconnect("Conexión cerrada");
  };

  const sendJson = (payload: Record<string, unknown>): boolean => {
    if (closedByCaller || disconnected || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  };

  return {
    sendInput(input: BrowserInputEvent): boolean {
      return sendJson({ type: "input", input });
    },
    sendViewport(viewport: BrowserViewport): boolean {
      return sendJson({ type: "viewport", width: viewport.width, height: viewport.height });
    },
    close(): void {
      closedByCaller = true;
      clearConnectTimer();
      try {
        ws.close();
      } catch {
        // Best-effort close.
      }
    }
  };
}

export function connectBrowserStream(
  token: string,
  handlers: {
    onStatus: (status: BrowserStatusSnapshot) => void;
    onFrame: (frame: BrowserFramePayload) => void;
    onError: (message: string) => void;
  }
): () => void {
  const controller = new AbortController();
  let stopped = false;

  void (async () => {
    try {
      const res = await fetch("/browser/stream", {
        headers: authHeaders(token),
        signal: controller.signal
      });
      if (!res.ok || !res.body) {
        if (!stopped) handlers.onError(`Navegador no disponible (${res.status})`);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = extractSseBlocks(buffer);
        buffer = parsed.rest;
        for (const item of parsed.events) {
          try {
            if (item.event === "status") {
              handlers.onStatus(JSON.parse(item.data) as BrowserStatusSnapshot);
            } else if (item.event === "frame") {
              handlers.onFrame(JSON.parse(item.data) as BrowserFramePayload);
            }
          } catch {
            // Ignore malformed SSE payload.
          }
        }
      }
    } catch (error) {
      if (!stopped && !controller.signal.aborted) {
        handlers.onError(error instanceof Error ? error.message : "Conexión perdida");
      }
    }
  })();

  return () => {
    stopped = true;
    controller.abort();
  };
}
