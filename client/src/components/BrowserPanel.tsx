import { useCallback, useEffect, useRef, useState } from "react";
import {
  connectBrowserSocket,
  connectBrowserStream,
  fetchBrowserStatus,
  manageBrowserTab,
  mapClientPointToViewport,
  navigateBrowser,
  sendBrowserInput,
  type BrowserInputEvent,
  type BrowserSocketConnection,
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
  const [hasFrame, setHasFrame] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reconnectSeq, setReconnectSeq] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const socketRef = useRef<BrowserSocketConnection | null>(null);
  const urlEditingRef = useRef(false);
  const hasFrameRef = useRef(false);
  const desiredViewportRef = useRef<{ width: number; height: number } | null>(null);
  const sentViewportRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const pasteQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Off-main-thread JPEG decoding queue: keeps only the newest blob while decoding
  // so fast 30 FPS bursts never backlog behind slow frames.
  const decodingRef = useRef(false);
  const latestBlobRef = useRef<Blob | null>(null);
  const pendingMoveRef = useRef<BrowserInputEvent | null>(null);
  const pendingWheelRef = useRef<{ x: number; y: number; deltaX: number; deltaY: number } | null>(null);
  const inputRafRef = useRef<number | null>(null);

  const dispatchInput = useCallback(
    (input: BrowserInputEvent) => {
      if (socketRef.current?.sendInput(input)) return;
      void sendBrowserInput(token, input).catch(() => undefined);
    },
    [token]
  );

  const flushPendingInputs = useCallback(() => {
    inputRafRef.current = null;
    const move = pendingMoveRef.current;
    if (move) {
      pendingMoveRef.current = null;
      dispatchInput(move);
    }
    const wheel = pendingWheelRef.current;
    if (wheel) {
      pendingWheelRef.current = null;
      dispatchInput({
        kind: "wheel",
        x: wheel.x,
        y: wheel.y,
        deltaX: wheel.deltaX,
        deltaY: wheel.deltaY
      });
    }
  }, [dispatchInput]);

  const scheduleInputFlush = useCallback(() => {
    if (inputRafRef.current === null) {
      inputRafRef.current = requestAnimationFrame(flushPendingInputs);
    }
  }, [flushPendingInputs]);

  const syncViewport = useCallback((next?: { width: number; height: number }) => {
    const target = next ?? desiredViewportRef.current;
    if (!target) return;
    desiredViewportRef.current = target;
    const prev = sentViewportRef.current;
    if (Math.abs(target.width - prev.width) < 24 && Math.abs(target.height - prev.height) < 24) {
      return;
    }
    if (socketRef.current?.sendViewport(target)) {
      sentViewportRef.current = target;
    }
  }, []);

  const paintBlob = useCallback((blob: Blob) => {
    latestBlobRef.current = blob;
    if (decodingRef.current) return;
    const drain = async () => {
      decodingRef.current = true;
      try {
        while (latestBlobRef.current) {
          const nextBlob = latestBlobRef.current;
          latestBlobRef.current = null;
          try {
            const bitmap = await createImageBitmap(nextBlob);
            const canvas = canvasRef.current;
            if (canvas) {
              if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
              }
              const ctx = canvas.getContext("2d");
              if (ctx) {
                ctx.drawImage(bitmap, 0, 0);
              }
            }
            bitmap.close();
            hasFrameRef.current = true;
            setHasFrame(true);
            setErrorMsg((prev) => (prev === "Error al decodificar un fotograma" ? null : prev));
          } catch {
            if (!latestBlobRef.current) {
              setErrorMsg("Error al decodificar un fotograma");
            }
          }
        }
      } finally {
        decodingRef.current = false;
      }
    };
    void drain();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setErrorMsg(null);
    let conn: BrowserSocketConnection | null = null;
    let sseCleanup: (() => void) | null = null;

    const startSseFallback = () => {
      if (cancelled || sseCleanup) return;
      sseCleanup = connectBrowserStream(token, {
        onStatus: (next) => {
          if (cancelled) return;
          setStatus(next);
          if (next.state.kind === "live" && !urlEditingRef.current) {
            setUrlInput(next.state.url);
          }
          if (next.state.kind === "error") setErrorMsg(next.state.message);
          else if (next.state.kind === "live") setErrorMsg(null);
        },
        onFrame: (nextFrame) => {
          if (cancelled) return;
          const bytes = Uint8Array.from(atob(nextFrame.data), (c) => c.charCodeAt(0));
          paintBlob(new Blob([bytes], { type: nextFrame.mimeType }));
        },
        onError: (msg) => {
          if (!cancelled) setErrorMsg(msg);
        }
      });
    };

    const openSocket = () => {
      if (cancelled || conn) return;
      conn = connectBrowserSocket(token, {
        onOpen: () => {
          if (cancelled) return;
          sentViewportRef.current = { width: 0, height: 0 };
          syncViewport();
        },
        onStatus: (next) => {
          if (cancelled) return;
          setStatus(next);
          if (next.state.kind === "live" && !urlEditingRef.current) {
            setUrlInput(next.state.url);
          }
          if (next.state.kind === "error") {
            setErrorMsg(next.state.message);
          } else if (next.state.kind === "live") {
            setErrorMsg(null);
          }
        },
        onFrameBlob: (blob) => {
          if (!cancelled) paintBlob(blob);
        },
        onDisconnect: (reason) => {
          if (cancelled) return;
          socketRef.current = null;
          if (!hasFrameRef.current) {
            startSseFallback();
          } else {
            setErrorMsg(reason);
          }
        }
      });
      socketRef.current = conn;
    };

    void fetchBrowserStatus(token)
      .then((initial) => {
        if (cancelled) return;
        setStatus(initial);
        if (initial.state.kind === "disabled") return;
        if (initial.state.kind === "live" && !urlEditingRef.current) {
          setUrlInput(initial.state.url);
        }
        openSocket();
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setErrorMsg(error instanceof Error ? error.message : "Navegador no disponible");
        openSocket();
      });

    return () => {
      cancelled = true;
      conn?.close();
      sseCleanup?.();
      socketRef.current = null;
      if (inputRafRef.current !== null) {
        cancelAnimationFrame(inputRafRef.current);
        inputRafRef.current = null;
      }
    };
  }, [token, reconnectSeq, paintBlob, syncViewport]);

  // Match remote viewport 1:1 to the rendered stage size (debounced).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const width = Math.round(Math.min(1920, Math.max(360, rect.width - 16)));
      const height = Math.round(Math.min(1200, Math.max(360, rect.height - 16)));
      desiredViewportRef.current = { width, height };
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        syncViewport({ width, height });
      }, 220);
    });
    observer.observe(stage);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [syncViewport]);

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
    urlEditingRef.current = false;
    if (!urlInput.trim()) return;
    void runNav({ kind: "goto", url: urlInput.trim() });
    stageRef.current?.focus();
  };

  const toRemotePoint = (clientX: number, clientY: number) => {
    const el = canvasRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return mapClientPointToViewport(clientX, clientY, rect, viewport);
  };

  const handleMouseEvent = (
    eventType: "mousePressed" | "mouseReleased" | "mouseMoved",
    event: React.MouseEvent<HTMLCanvasElement>
  ) => {
    const point = toRemotePoint(event.clientX, event.clientY);
    if (!point) return;
    const button: "left" | "middle" | "right" =
      event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
    const payload: BrowserInputEvent = {
      kind: "mouse",
      eventType,
      x: point.x,
      y: point.y,
      button,
      clickCount: eventType === "mouseMoved" ? 0 : 1
    };
    if (eventType === "mouseMoved") {
      pendingMoveRef.current = payload;
      scheduleInputFlush();
      return;
    }
    event.preventDefault();
    stageRef.current?.focus();
    dispatchInput(payload);
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    const point = toRemotePoint(event.clientX, event.clientY);
    if (!point) return;
    const prev = pendingWheelRef.current;
    pendingWheelRef.current = {
      x: point.x,
      y: point.y,
      deltaX: (prev?.deltaX ?? 0) + event.deltaX,
      deltaY: (prev?.deltaY ?? 0) + event.deltaY
    };
    scheduleInputFlush();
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
    dispatchInput({
      kind: "key",
      eventType: "keyDown",
      key: event.key,
      code: event.code,
      ...(text ? { text } : {}),
      modifiers
    });
  };

  const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    dispatchInput({
      kind: "key",
      eventType: "keyUp",
      key: event.key,
      code: event.code
    });
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text) return;
    event.preventDefault();
    const CHUNK = 4096;
    const chunks: string[] = [];
    for (let i = 0; i < text.length; ) {
      let end = Math.min(text.length, i + CHUNK);
      if (end < text.length) {
        const code = text.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end -= 1;
      }
      chunks.push(text.slice(i, end));
      i = end;
    }
    pasteQueueRef.current = pasteQueueRef.current.then(async () => {
      for (const chunk of chunks) {
        const payload: BrowserInputEvent = { kind: "text", text: chunk };
        if (socketRef.current?.sendInput(payload)) continue;
        try {
          await sendBrowserInput(token, payload);
        } catch {
          // Ignore individual chunk errors without breaking subsequent pastes.
        }
      }
    });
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
            onFocus={() => {
              urlEditingRef.current = true;
            }}
            onBlur={() => {
              urlEditingRef.current = false;
            }}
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

      {/* Live canvas viewport stage */}
      <div
        ref={stageRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onPaste={handlePaste}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-zinc-950/90 p-2 outline-none focus:ring-1 focus:ring-accent/40"
      >
        <canvas
          ref={canvasRef}
          onMouseDown={(e) => handleMouseEvent("mousePressed", e)}
          onMouseUp={(e) => handleMouseEvent("mouseReleased", e)}
          onMouseMove={(e) => handleMouseEvent("mouseMoved", e)}
          onWheel={handleWheel}
          onContextMenu={(e) => e.preventDefault()}
          className={`max-h-full max-w-full cursor-pointer select-none rounded-md bg-white shadow-lg ${
            hasFrame ? "block" : "hidden"
          }`}
        />
        {!hasFrame && (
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
        {errorMsg && hasFrame && (
          <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 rounded-md bg-rose-950/95 px-3 py-1.5 text-xs text-rose-100">
            <span className="truncate">{errorMsg}</span>
            <button
              type="button"
              onClick={() => setReconnectSeq((n) => n + 1)}
              className="shrink-0 rounded border border-rose-700 px-2 py-0.5 text-xs text-rose-100 hover:bg-rose-900"
            >
              Reconectar
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
