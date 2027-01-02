import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectBrowserStream,
  manageBrowserTab,
  mapClientPointToViewport,
  navigateBrowser,
  sendBrowserInput,
  type BrowserFramePayload,
  type BrowserStatusSnapshot
} from "../lib/browser";

interface BrowserPanelProps {
  token: string;
  onClose: () => void;
  narrow?: boolean;
}

function statusMeta(status: BrowserStatusSnapshot | null): { label: string; dotClass: string } {
  if (!status) return { label: "Conectando…", dotClass: "bg-amber-500" };
  switch (status.state.kind) {
    case "live":
      return { label: "En vivo", dotClass: "bg-emerald-500" };
    case "connecting":
      return { label: "Conectando…", dotClass: "bg-amber-500" };
    case "disconnected":
      return { label: "Desconectado", dotClass: "bg-zinc-400" };
    case "disabled":
      return { label: "No configurado", dotClass: "bg-zinc-400" };
    case "error":
      return { label: "Error", dotClass: "bg-rose-500" };
  }
}

export default function BrowserPanel({ token, onClose, narrow = false }: BrowserPanelProps) {
  const [status, setStatus] = useState<BrowserStatusSnapshot | null>(null);
  const [frame, setFrame] = useState<BrowserFramePayload | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [urlEditing, setUrlEditing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reconnectSeq, setReconnectSeq] = useState(0);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const lastMoveAt = useRef(0);

  useEffect(() => {
    setErrorMsg(null);
    return connectBrowserStream(token, {
      onStatus: (next) => {
        setStatus(next);
        if (next.state.kind === "live" && !urlEditing) {
          setUrlInput(next.state.url);
        }
        if (next.state.kind === "error") {
          setErrorMsg(next.state.message);
        } else {
          setErrorMsg(null);
        }
      },
      onFrame: (nextFrame) => {
        setFrame(nextFrame);
      },
      onError: (msg) => {
        setErrorMsg(msg);
      }
    });
  }, [token, reconnectSeq, urlEditing]);

  const viewport = status?.viewport ?? { width: 1280, height: 800 };
  const liveState = status?.state.kind === "live" ? status.state : null;
  const tabs = liveState?.tabs ?? [];
  const meta = statusMeta(status);

  const runNav = useCallback(
    async (action: Parameters<typeof navigateBrowser>[1]) => {
      try {
        setErrorMsg(null);
        const next = await navigateBrowser(token, action);
        setStatus(next);
        if (next.state.kind === "live") {
          setUrlInput(next.state.url);
        }
      } catch (error) {
        setErrorMsg(error instanceof Error ? error.message : "Error al navegar");
      }
    },
    [token]
  );

  const handleUrlSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setUrlEditing(false);
    if (!urlInput.trim()) return;
    void runNav({ kind: "goto", url: urlInput.trim() });
    stageRef.current?.focus();
  };

  const toRemotePoint = (clientX: number, clientY: number) => {
    const el = imgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return mapClientPointToViewport(clientX, clientY, rect, viewport);
  };

  const handleMouseEvent = (
    eventType: "mousePressed" | "mouseReleased" | "mouseMoved",
    event: React.MouseEvent<HTMLImageElement>
  ) => {
    if (eventType === "mouseMoved") {
      const now = Date.now();
      if (now - lastMoveAt.current < 50) return;
      lastMoveAt.current = now;
    } else {
      event.preventDefault();
      stageRef.current?.focus();
    }
    const point = toRemotePoint(event.clientX, event.clientY);
    if (!point) return;
    const button: "left" | "middle" | "right" =
      event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
    void sendBrowserInput(token, {
      kind: "mouse",
      eventType,
      x: point.x,
      y: point.y,
      button,
      clickCount: eventType === "mouseMoved" ? 0 : 1
    }).catch(() => undefined);
  };

  const handleWheel = (event: React.WheelEvent<HTMLImageElement>) => {
    const point = toRemotePoint(event.clientX, event.clientY);
    if (!point) return;
    void sendBrowserInput(token, {
      kind: "wheel",
      x: point.x,
      y: point.y,
      deltaX: event.deltaX,
      deltaY: event.deltaY
    }).catch(() => undefined);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || (event.ctrlKey && (event.key === "v" || event.key === "c" || event.key === "r"))) {
      return;
    }
    event.preventDefault();
    const modifiers =
      (event.altKey ? 1 : 0) |
      (event.ctrlKey ? 2 : 0) |
      (event.metaKey ? 4 : 0) |
      (event.shiftKey ? 8 : 0);
    const text = event.key.length === 1 ? event.key : undefined;
    void sendBrowserInput(token, {
      kind: "key",
      eventType: "keyDown",
      key: event.key,
      code: event.code,
      ...(text ? { text } : {}),
      modifiers
    }).catch(() => undefined);
  };

  const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    void sendBrowserInput(token, {
      kind: "key",
      eventType: "keyUp",
      key: event.key,
      code: event.code
    }).catch(() => undefined);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text) return;
    event.preventDefault();
    void sendBrowserInput(token, { kind: "text", text }).catch(() => undefined);
  };

  const handleTabAction = (action: Parameters<typeof manageBrowserTab>[1]) => {
    void manageBrowserTab(token, action)
      .then((next) => {
        setStatus(next);
        if (next.state.kind === "live") setUrlInput(next.state.url);
      })
      .catch((error: unknown) => {
        setErrorMsg(error instanceof Error ? error.message : "Error al gestionar pestaña");
      });
  };

  const containerClass = narrow
    ? "fixed inset-0 z-50 flex flex-col bg-canvas"
    : "flex h-full min-w-[360px] flex-1 flex-col border-l border-line bg-canvas";

  return (
    <section
      aria-label="Navegador en vivo"
      data-testid="live-browser-panel"
      className={containerClass}
    >
      {/* Top chrome: status + tabs + close */}
      <header className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
          <span className={`inline-block h-2 w-2 rounded-full ${meta.dotClass}`} />
          <span>Navegador</span>
          <span className="text-muted">· {meta.label}</span>
        </div>

        <div className="ml-2 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => (
            <div
              key={tab.targetId}
              className={`group flex max-w-[160px] shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs ${
                tab.active
                  ? "bg-canvas text-ink shadow-xs ring-1 ring-line"
                  : "text-muted hover:bg-canvas/60 hover:text-ink"
              }`}
            >
              <button
                type="button"
                className="truncate text-left"
                title={tab.title || tab.url}
                onClick={() => handleTabAction({ kind: "select", targetId: tab.targetId })}
              >
                {tab.title || tab.url}
              </button>
              {tabs.length > 1 && (
                <button
                  type="button"
                  aria-label="Cerrar pestaña"
                  className="ml-0.5 rounded px-0.5 text-muted hover:text-ink"
                  onClick={() => handleTabAction({ kind: "close", targetId: tab.targetId })}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            aria-label="Nueva pestaña"
            title="Nueva pestaña"
            className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-canvas hover:text-ink"
            onClick={() => handleTabAction({ kind: "new", url: "about:blank" })}
          >
            +
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar navegador"
          className="rounded-md px-2 py-1 text-xs text-muted hover:bg-canvas hover:text-ink"
        >
          Cerrar
        </button>
      </header>

      {/* URL / navigation bar */}
      <div className="flex items-center gap-1.5 border-b border-line bg-surface/60 px-3 py-1.5">
        <button
          type="button"
          aria-label="Atrás"
          onClick={() => void runNav({ kind: "back" })}
          className="rounded px-1.5 py-1 text-xs text-muted hover:bg-canvas hover:text-ink"
        >
          ←
        </button>
        <button
          type="button"
          aria-label="Adelante"
          onClick={() => void runNav({ kind: "forward" })}
          className="rounded px-1.5 py-1 text-xs text-muted hover:bg-canvas hover:text-ink"
        >
          →
        </button>
        <button
          type="button"
          aria-label="Recargar"
          onClick={() => void runNav({ kind: "reload" })}
          className="rounded px-1.5 py-1 text-xs text-muted hover:bg-canvas hover:text-ink"
        >
          ↻
        </button>
        <form onSubmit={handleUrlSubmit} className="flex min-w-0 flex-1 items-center gap-1.5">
          <input
            type="text"
            value={urlInput}
            onFocus={() => setUrlEditing(true)}
            onBlur={() => setUrlEditing(false)}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://example.com"
            aria-label="Dirección URL"
            className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <button
            type="submit"
            className="rounded-md border border-line bg-canvas px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface"
          >
            Ir
          </button>
        </form>
      </div>

      {/* Live viewport stage */}
      <div
        ref={stageRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onPaste={handlePaste}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-zinc-950/90 p-2 outline-none focus:ring-1 focus:ring-accent/40"
      >
        {frame ? (
          <img
            ref={imgRef}
            src={`data:${frame.mimeType};base64,${frame.data}`}
            alt={liveState?.title || "Vista del navegador en vivo"}
            draggable={false}
            onMouseDown={(e) => handleMouseEvent("mousePressed", e)}
            onMouseUp={(e) => handleMouseEvent("mouseReleased", e)}
            onMouseMove={(e) => handleMouseEvent("mouseMoved", e)}
            onWheel={handleWheel}
            onContextMenu={(e) => e.preventDefault()}
            className="max-h-full max-w-full cursor-pointer select-none rounded-md bg-white shadow-lg"
          />
        ) : (
          <div className="flex max-w-sm flex-col items-center gap-2 text-center text-xs text-zinc-400">
            <p>
              {status?.state.kind === "disabled"
                ? "El navegador en vivo no está configurado en este daemon (PI_SYNC_BROWSER_URL)."
                : errorMsg || "Conectando al navegador persistente…"}
            </p>
            {status?.state.kind !== "disabled" && (
              <button
                type="button"
                onClick={() => setReconnectSeq((n) => n + 1)}
                className="rounded-md border border-zinc-700 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
              >
                Reintentar conexión
              </button>
            )}
          </div>
        )}
        {errorMsg && frame && (
          <div className="pointer-events-none absolute bottom-3 left-3 right-3 rounded-md bg-rose-950/90 px-3 py-1.5 text-xs text-rose-100">
            {errorMsg}
          </div>
        )}
      </div>
    </section>
  );
}
