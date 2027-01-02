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

export type BrowserStreamEvent =
  | { type: "status"; status: BrowserStatusSnapshot }
  | {
      type: "frame";
      data: string;
      mimeType: "image/jpeg" | "image/png";
      width: number;
      height: number;
      timestamp: number;
    };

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

export class BrowserBridgeError extends Error {
  readonly code: "disabled" | "invalid_url" | "invalid_input" | "not_found" | "cdp_error" | "unavailable";
  readonly statusCode: number;

  constructor(
    code: BrowserBridgeError["code"],
    message: string,
    statusCode: number
  ) {
    super(message);
    this.name = "BrowserBridgeError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface BrowserWebSocket {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
}

export interface BrowserBridgeOptions {
  /** Base HTTP or WebSocket CDP URL (e.g. `http://127.0.0.1:9222` or `ws://127.0.0.1:9222/`). */
  cdpUrl?: string;
  /** Optional bearer token for CDP endpoints that require authentication. */
  token?: string;
  /** Default viewport dimensions. */
  viewport?: BrowserViewport;
  /** Injectable WebSocket constructor for unit tests. */
  createWebSocket?: (url: string) => BrowserWebSocket;
  /** Injectable fetch implementation for `/json/version` discovery in tests. */
  fetchFn?: typeof fetch;
  /** Timeout per CDP RPC call in ms (default 10000). */
  commandTimeoutMs?: number;
}

export interface BrowserBridge {
  readonly enabled: boolean;
  getStatus(): BrowserStatusSnapshot;
  subscribe(listener: (event: BrowserStreamEvent) => void): () => void;
  navigate(action: BrowserNavigateAction): Promise<BrowserStatusSnapshot>;
  dispatchInput(input: BrowserInputEvent): Promise<void>;
  setViewport(viewport: BrowserViewport): Promise<BrowserStatusSnapshot>;
  manageTab(action: BrowserTabAction): Promise<BrowserStatusSnapshot>;
  dispose(): void;
}

const DEFAULT_VIEWPORT: BrowserViewport = { width: 1280, height: 800 };
const MIN_WIDTH = 320;
const MAX_WIDTH = 1920;
const MIN_HEIGHT = 320;
const MAX_HEIGHT = 1200;
const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;
const WS_OPEN = 1;

interface PendingCdpCall {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface CdpTargetInfo {
  targetId: string;
  type?: string;
  title?: string;
  url?: string;
}

function clampViewport(vp: BrowserViewport): BrowserViewport {
  const width = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, vp.width)));
  const height = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, vp.height)));
  return { width, height };
}

export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BrowserBridgeError("invalid_url", "URL cannot be empty", 400);
  }
  if (trimmed === "about:blank") return "about:blank";
  // Bare host:port (e.g. "localhost:3000" or "app.local:8080/path") has a colon
  // followed by digits, not a URL scheme.
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:[/?#]|$))/.test(trimmed);
  const candidate = hasScheme
    ? trimmed
    : /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new BrowserBridgeError("invalid_url", "Invalid URL", 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BrowserBridgeError(
      "invalid_url",
      `Unsupported URL scheme: ${parsed.protocol}`,
      400
    );
  }
  return parsed.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseTargetInfos(raw: unknown): CdpTargetInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: CdpTargetInfo[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.targetId !== "string" || !item.targetId) continue;
    out.push({
      targetId: item.targetId,
      ...(typeof item.type === "string" ? { type: item.type } : {}),
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(typeof item.url === "string" ? { url: item.url } : {})
    });
  }
  return out;
}

function appendToken(wsUrl: string, token: string | undefined): string {
  if (!token) return wsUrl;
  const parsed = new URL(wsUrl);
  if (!parsed.searchParams.has("token")) {
    parsed.searchParams.set("token", token);
  }
  return parsed.toString();
}

async function resolveCdpWsUrl(
  cdpUrl: string,
  token: string | undefined,
  fetchFn: typeof fetch
): Promise<string> {
  const trimmed = cdpUrl.trim();
  if (trimmed.startsWith("ws://") || trimmed.startsWith("wss://")) {
    return appendToken(trimmed, token);
  }
  const base = trimmed.replace(/\/+$/, "");
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetchFn(`${base}/json/version`, { headers });
  if (!res.ok) {
    throw new BrowserBridgeError(
      "unavailable",
      `CDP discovery failed (${res.status})`,
      502
    );
  }
  const body: unknown = await res.json();
  if (isRecord(body) && typeof body.webSocketDebuggerUrl === "string" && body.webSocketDebuggerUrl) {
    return appendToken(body.webSocketDebuggerUrl, token);
  }
  const fallback = base.replace(/^http/i, "ws") + "/";
  return appendToken(fallback, token);
}

export function createBrowserBridge(options: BrowserBridgeOptions = {}): BrowserBridge {
  const cdpUrl = options.cdpUrl?.trim() || undefined;
  const token = options.token?.trim() || undefined;
  const commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? fetch;
  const createWs =
    options.createWebSocket ??
    ((url: string) => new WebSocket(url) as unknown as BrowserWebSocket);

  let viewport: BrowserViewport = clampViewport(options.viewport ?? DEFAULT_VIEWPORT);
  let state: BrowserConnectionState = cdpUrl ? { kind: "disconnected" } : { kind: "disabled" };
  let updatedAt = Date.now();
  let disposed = false;

  let ws: BrowserWebSocket | null = null;
  let connectPromise: Promise<void> | null = null;
  let nextId = 1;
  const pending = new Map<number, PendingCdpCall>();
  const subscribers = new Set<(event: BrowserStreamEvent) => void>();

  let activeTargetId: string | null = null;
  let activeSessionId: string | null = null;
  let screencastActive = false;
  let lastFrame: Extract<BrowserStreamEvent, { type: "frame" }> | null = null;

  function snapshot(): BrowserStatusSnapshot {
    return { state, viewport, updatedAt };
  }

  function emit(event: BrowserStreamEvent): void {
    for (const listener of subscribers) {
      try {
        listener(event);
      } catch {
        // One broken subscriber must not interrupt others.
      }
    }
  }

  function setState(next: BrowserConnectionState): void {
    state = next;
    updatedAt = Date.now();
    emit({ type: "status", status: snapshot() });
  }

  function rejectAllPending(reason: string): void {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new BrowserBridgeError("unavailable", reason, 502));
    }
  }

  function sendCdp(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string
  ): Promise<Record<string, unknown>> {
    if (!ws || ws.readyState !== WS_OPEN) {
      return Promise.reject(
        new BrowserBridgeError("unavailable", "Browser CDP socket is not connected", 502)
      );
    }
    const id = nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new BrowserBridgeError("cdp_error", `CDP timeout calling ${method}`, 504));
      }, commandTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        ws!.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(
          new BrowserBridgeError(
            "unavailable",
            error instanceof Error ? error.message : "Failed to send CDP command",
            502
          )
        );
      }
    });
  }

  function handleCdpMessage(rawData: unknown): void {
    const text = typeof rawData === "string" ? rawData : String(rawData);
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(msg)) return;

    if (typeof msg.id === "number") {
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (isRecord(msg.error)) {
        const errMsg = typeof msg.error.message === "string" ? msg.error.message : "CDP command failed";
        entry.reject(new BrowserBridgeError("cdp_error", errMsg, 502));
      } else {
        entry.resolve(isRecord(msg.result) ? msg.result : {});
      }
      return;
    }

    if (typeof msg.method !== "string") return;
    const params = isRecord(msg.params) ? msg.params : {};
    const msgSessionId = typeof msg.sessionId === "string" ? msg.sessionId : undefined;

    if (msg.method === "Page.screencastFrame" && msgSessionId === activeSessionId) {
      const data = typeof params.data === "string" ? params.data : "";
      const frameSessionId = typeof params.sessionId === "number" ? params.sessionId : undefined;
      const meta = isRecord(params.metadata) ? params.metadata : {};
      const width = typeof meta.deviceWidth === "number" && meta.deviceWidth > 0 ? meta.deviceWidth : viewport.width;
      const height = typeof meta.deviceHeight === "number" && meta.deviceHeight > 0 ? meta.deviceHeight : viewport.height;
      if (frameSessionId !== undefined && activeSessionId) {
        void sendCdp("Page.screencastFrameAck", { sessionId: frameSessionId }, activeSessionId).catch(() => undefined);
      }
      if (data) {
        const frameEvent: Extract<BrowserStreamEvent, { type: "frame" }> = {
          type: "frame",
          data,
          mimeType: "image/jpeg",
          width,
          height,
          timestamp: Date.now()
        };
        lastFrame = frameEvent;
        emit(frameEvent);
      }
      return;
    }

    if (
      (msg.method === "Page.frameNavigated" || msg.method === "Page.loadEventFired") &&
      msgSessionId === activeSessionId
    ) {
      void refreshLiveState().catch(() => undefined);
    }
  }

  async function refreshLiveState(): Promise<BrowserStatusSnapshot> {
    if (!ws || ws.readyState !== WS_OPEN || !activeTargetId) {
      return snapshot();
    }
    const targetsRes = await sendCdp("Target.getTargets");
    const pageTargets = parseTargetInfos(targetsRes.targetInfos).filter(
      (target) => !target.type || target.type === "page"
    );
    const active = pageTargets.find((target) => target.targetId === activeTargetId);
    const tabs: BrowserTab[] = pageTargets.map((target) => ({
      targetId: target.targetId,
      url: target.url ?? "about:blank",
      title: target.title || target.url || "New Tab",
      active: target.targetId === activeTargetId
    }));
    setState({
      kind: "live",
      targetId: activeTargetId,
      url: active?.url ?? "about:blank",
      title: active?.title || active?.url || "New Tab",
      viewport,
      tabs
    });
    return snapshot();
  }

  async function attachToTarget(targetId: string): Promise<void> {
    if (activeSessionId && screencastActive) {
      await sendCdp("Page.stopScreencast", {}, activeSessionId).catch(() => undefined);
      screencastActive = false;
    }
    const attached = await sendCdp("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = typeof attached.sessionId === "string" ? attached.sessionId : "";
    if (!sessionId) {
      throw new BrowserBridgeError("cdp_error", "Target.attachToTarget returned no sessionId", 502);
    }
    activeTargetId = targetId;
    activeSessionId = sessionId;
    await sendCdp("Page.enable", {}, sessionId);
    await sendCdp(
      "Emulation.setDeviceMetricsOverride",
      {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: false
      },
      sessionId
    );
    await refreshLiveState();
    if (subscribers.size > 0) {
      await startScreencastIfNeeded();
    }
  }

  async function captureInitialFrame(): Promise<void> {
    if (!activeSessionId || subscribers.size === 0) return;
    const shot = await sendCdp(
      "Page.captureScreenshot",
      { format: "jpeg", quality: 75 },
      activeSessionId
    ).catch(() => null);
    if (!shot || typeof shot.data !== "string" || !shot.data) return;
    const frameEvent: Extract<BrowserStreamEvent, { type: "frame" }> = {
      type: "frame",
      data: shot.data,
      mimeType: "image/jpeg",
      width: viewport.width,
      height: viewport.height,
      timestamp: Date.now()
    };
    lastFrame = frameEvent;
    emit(frameEvent);
  }

  async function startScreencastIfNeeded(): Promise<void> {
    if (!activeSessionId || screencastActive || subscribers.size === 0) return;
    screencastActive = true;
    try {
      await sendCdp(
        "Page.startScreencast",
        {
          format: "jpeg",
          quality: 65,
          maxWidth: viewport.width,
          maxHeight: viewport.height,
          maxFramesInFlight: 4
        },
        activeSessionId
      );
      await captureInitialFrame();
    } catch {
      screencastActive = false;
      await captureInitialFrame();
    }
  }

  async function stopScreencastIfIdle(): Promise<void> {
    if (!activeSessionId || !screencastActive || subscribers.size > 0) return;
    screencastActive = false;
    await sendCdp("Page.stopScreencast", {}, activeSessionId).catch(() => undefined);
  }

  function cleanupSocket(reason: string): void {
    ws = null;
    activeTargetId = null;
    activeSessionId = null;
    screencastActive = false;
    rejectAllPending(reason);
    if (!disposed && cdpUrl) {
      setState({ kind: "disconnected", reason });
    }
  }

  async function ensureConnected(): Promise<void> {
    if (!cdpUrl) {
      throw new BrowserBridgeError("disabled", "Live browser is not configured (PI_SYNC_BROWSER_URL)", 503);
    }
    if (ws && ws.readyState === WS_OPEN && activeSessionId) {
      return;
    }
    if (connectPromise) {
      return connectPromise;
    }
    connectPromise = (async () => {
      setState({ kind: "connecting" });
      let openedSocket: BrowserWebSocket | null = null;
      try {
        const wsUrl = await resolveCdpWsUrl(cdpUrl, token, fetchFn);
        const socket = createWs(wsUrl);
        openedSocket = socket;
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
              socket.close();
            } catch {
              // Best-effort close on timeout.
            }
            reject(new BrowserBridgeError("unavailable", "Timed out connecting to CDP", 502));
          }, commandTimeoutMs);
          socket.addEventListener("open", () => {
            if (settled) {
              try {
                socket.close();
              } catch {
                // Close late-opening socket after timeout.
              }
              return;
            }
            settled = true;
            clearTimeout(timer);
            resolve();
          });
          socket.addEventListener("error", () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new BrowserBridgeError("unavailable", "Failed to connect to CDP WebSocket", 502));
          });
        });

        ws = socket;
        socket.addEventListener("message", (event) => handleCdpMessage(event.data));
        socket.addEventListener("close", () => {
          if (ws === socket) cleanupSocket("CDP connection closed");
        });
        socket.addEventListener("error", () => {
          if (ws === socket) cleanupSocket("CDP socket error");
        });

        const targetsRes = await sendCdp("Target.getTargets");
        const pages = parseTargetInfos(targetsRes.targetInfos).filter(
          (target) => !target.type || target.type === "page"
        );
        let targetId = pages[0]?.targetId;
        if (!targetId) {
          const created = await sendCdp("Target.createTarget", { url: "about:blank" });
          targetId = typeof created.targetId === "string" ? created.targetId : "";
        }
        if (!targetId) {
          throw new BrowserBridgeError("cdp_error", "Could not acquire a browser tab target", 502);
        }
        await attachToTarget(targetId);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to connect to browser";
        if (openedSocket) {
          try {
            openedSocket.close();
          } catch {
            // Best-effort close on failed setup.
          }
        }
        ws = null;
        activeTargetId = null;
        activeSessionId = null;
        screencastActive = false;
        setState({ kind: "error", message });
        throw error instanceof BrowserBridgeError
          ? error
          : new BrowserBridgeError("unavailable", message, 502);
      } finally {
        connectPromise = null;
      }
    })();
    return connectPromise;
  }

  return {
    enabled: Boolean(cdpUrl),

    getStatus(): BrowserStatusSnapshot {
      return snapshot();
    },

    subscribe(listener: (event: BrowserStreamEvent) => void): () => void {
      subscribers.add(listener);
      listener({ type: "status", status: snapshot() });
      if (lastFrame && state.kind === "live") {
        listener(lastFrame);
      }
      if (cdpUrl) {
        void ensureConnected()
          .then(() => startScreencastIfNeeded())
          .catch(() => undefined);
      }
      return () => {
        subscribers.delete(listener);
        if (subscribers.size === 0) {
          void stopScreencastIfIdle();
        }
      };
    },

    async navigate(action: BrowserNavigateAction): Promise<BrowserStatusSnapshot> {
      await ensureConnected();
      const sid = activeSessionId!;
      switch (action.kind) {
        case "goto": {
          const url = normalizeBrowserUrl(action.url);
          await sendCdp("Page.navigate", { url }, sid);
          break;
        }
        case "reload":
          await sendCdp("Page.reload", {}, sid);
          break;
        case "back":
        case "forward": {
          const history = await sendCdp("Page.getNavigationHistory", {}, sid);
          const currentIndex = typeof history.currentIndex === "number" ? history.currentIndex : 0;
          const entries = Array.isArray(history.entries) ? history.entries : [];
          const nextIndex = action.kind === "back" ? currentIndex - 1 : currentIndex + 1;
          const target = entries[nextIndex];
          if (isRecord(target) && typeof target.id === "number") {
            await sendCdp("Page.navigateToHistoryEntry", { entryId: target.id }, sid);
          }
          break;
        }
      }
      const next = await refreshLiveState();
      await captureInitialFrame();
      return next;
    },

    async dispatchInput(input: BrowserInputEvent): Promise<void> {
      await ensureConnected();
      const sid = activeSessionId!;
      switch (input.kind) {
        case "mouse":
          await sendCdp(
            "Input.dispatchMouseEvent",
            {
              type: input.eventType,
              x: Math.round(input.x),
              y: Math.round(input.y),
              button: input.button ?? "left",
              clickCount: input.clickCount ?? (input.eventType === "mouseMoved" ? 0 : 1)
            },
            sid
          );
          break;
        case "wheel":
          await sendCdp(
            "Input.dispatchMouseEvent",
            {
              type: "mouseWheel",
              x: Math.round(input.x),
              y: Math.round(input.y),
              deltaX: Math.round(input.deltaX),
              deltaY: Math.round(input.deltaY)
            },
            sid
          );
          break;
        case "key":
          await sendCdp(
            "Input.dispatchKeyEvent",
            {
              type: input.eventType,
              key: input.key,
              ...(input.code ? { code: input.code } : {}),
              ...(input.text ? { text: input.text } : {}),
              ...(typeof input.modifiers === "number" ? { modifiers: input.modifiers } : {})
            },
            sid
          );
          break;
        case "text":
          for (const ch of input.text) {
            await sendCdp("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch }, sid);
            await sendCdp("Input.dispatchKeyEvent", { type: "keyUp", key: ch }, sid);
          }
          break;
      }
    },

    async setViewport(nextViewport: BrowserViewport): Promise<BrowserStatusSnapshot> {
      viewport = clampViewport(nextViewport);
      if (ws && ws.readyState === WS_OPEN && activeSessionId) {
        await sendCdp(
          "Emulation.setDeviceMetricsOverride",
          {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: 1,
            mobile: false
          },
          activeSessionId
        );
        if (screencastActive) {
          await sendCdp("Page.stopScreencast", {}, activeSessionId).catch(() => undefined);
          screencastActive = false;
          await startScreencastIfNeeded();
        }
        return refreshLiveState();
      }
      updatedAt = Date.now();
      return snapshot();
    },

    async manageTab(action: BrowserTabAction): Promise<BrowserStatusSnapshot> {
      await ensureConnected();
      switch (action.kind) {
        case "new": {
          const url = action.url ? normalizeBrowserUrl(action.url) : "about:blank";
          const created = await sendCdp("Target.createTarget", { url });
          const targetId = typeof created.targetId === "string" ? created.targetId : "";
          if (!targetId) {
            throw new BrowserBridgeError("cdp_error", "Target.createTarget returned no targetId", 502);
          }
          await attachToTarget(targetId);
          return snapshot();
        }
        case "select": {
          const targetsRes = await sendCdp("Target.getTargets");
          const exists = parseTargetInfos(targetsRes.targetInfos).some(
            (target) => target.targetId === action.targetId
          );
          if (!exists) {
            throw new BrowserBridgeError("not_found", `Unknown tab: ${action.targetId}`, 404);
          }
          await attachToTarget(action.targetId);
          return snapshot();
        }
        case "close": {
          await sendCdp("Target.closeTarget", { targetId: action.targetId });
          if (action.targetId === activeTargetId) {
            const targetsRes = await sendCdp("Target.getTargets");
            const remaining = parseTargetInfos(targetsRes.targetInfos).filter(
              (target) => (!target.type || target.type === "page") && target.targetId !== action.targetId
            );
            let nextTargetId = remaining[0]?.targetId;
            if (!nextTargetId) {
              const created = await sendCdp("Target.createTarget", { url: "about:blank" });
              nextTargetId = typeof created.targetId === "string" ? created.targetId : "";
            }
            if (nextTargetId) {
              await attachToTarget(nextTargetId);
            }
          } else {
            await refreshLiveState();
          }
          return snapshot();
        }
      }
    },

    dispose(): void {
      disposed = true;
      subscribers.clear();
      rejectAllPending("Browser bridge disposed");
      if (ws) {
        try {
          ws.close();
        } catch {
          // Best-effort close.
        }
        ws = null;
      }
      activeTargetId = null;
      activeSessionId = null;
      screencastActive = false;
    }
  };
}
