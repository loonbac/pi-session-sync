import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import "./motion.css";
import "./scroll.css";
import { useVisualHeight } from "./lib/use-visual-height";
import { APP_VERSION } from "./version";
import TaskRows, { type TaskRow } from "./components/primitives/TaskRows";
import type { ApprovalQuestion } from "./components/primitives/ApprovalCard";
import ChatView from "./chat";
// Plain JS shared with the daemon's static shell (typed as any here); the
// aggregate shape it consumes is covered by the server tests, not by types.
import { groupByProject } from "../../pwa/group.js";
import { pickPrefetchIds, prefetchThreads, shouldPrefetchConnection } from "./lib/prefetch";

type SessionActivity = "starting" | "thinking" | "tooling" | "editing" | "idle" | "error" | "unknown";
type SessionSource = "published" | "attached" | "transcript";

interface SessionApproval {
  id: string;
  kind: string;
  summary: string;
  askedAt: number;
  questions?: ApprovalQuestion[];
}

interface SessionSnapshot {
  sessionId: string;
  name: string;
  cwd: string;
  provider: string;
  model: string;
  activity: SessionActivity;
  startedAt: number;
  approvals: SessionApproval[];
  models?: { provider: string; id: string; name?: string }[];
  commands?: { name: string; description?: string; source: string }[];
  source?: SessionSource;
  reachable?: boolean;
}

interface Aggregate {
  sessions: SessionSnapshot[];
  subagents: number;
}

/**
 * Device token: ?token= wins and is remembered, stored token otherwise.
 * Same contract as the vanilla shell, so both clients share devices.
 */
function readToken(): string {
  const fromUrl = new URLSearchParams(location.search).get("token") || "";
  try {
    if (fromUrl) {
      localStorage.setItem("piToken", fromUrl);
      return fromUrl;
    }
    return localStorage.getItem("piToken") || "";
  } catch {
    return fromUrl;
  }
}

function toRow(session: SessionSnapshot): TaskRow {
  const source = session.source ?? "published";
  const stateLabel =
    source === "attached"
      ? "alcanzable (silenciosa)"
      : source === "transcript"
      ? "solo lectura"
      : undefined;

  const isUnknown = session.activity === "unknown";

  return {
    key: session.sessionId,
    label: session.name || session.sessionId,
    amount: stateLabel,
    status: isUnknown ? "done" : session.activity === "idle" ? "done" : "running",
    details: [
      ...(stateLabel ? [{ label: "estado", meta: stateLabel }] : []),
      { label: "model", meta: session.model || session.provider || "—" },
      { label: "cwd", meta: session.cwd || "—" },
      ...(session.approvals.length > 0
        ? [{ label: "pendientes", meta: String(session.approvals.length) }]
        : [])
    ]
  };
}

let cleanupUpdateFlow = () => {};

function UpdatePill() {
  // Materializa al entrar (blur + escala + opacidad juntos) con una transition,
  // no con keyframes: si el pill se vuelve a montar, revierte desde donde está.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50 mx-auto max-w-[720px]">
      <button
        type="button"
        onClick={() => window.location.reload()}
        className={
          "glass-pill flex h-11 w-full items-center justify-center rounded-full text-[15px] font-medium tracking-[0.005em] text-ink shadow-raised " +
          (shown ? "is-in" : "")
        }
      >
        Nueva versión lista — Actualizar
      </button>
    </div>
  );
}

function App() {
  const [token, setToken] = useState(readToken);
  const [groups, setGroups] = useState<{ name: string; sessions: SessionSnapshot[] }[]>([]);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [authError, setAuthError] = useState("");

  const saveToken = () => {
    const value = tokenDraft.trim();
    if (!value) return;
    setAuthError("");
    try {
      localStorage.setItem("piToken", value);
    } catch {
      // Sin almacenamiento se sigue con lo que dure la sesión.
    }
    setTokenDraft("");
    setToken(value);
  };

  const visualHeight = useVisualHeight();
  const rootStyle = visualHeight ? { height: visualHeight } : undefined;
  const [updateReady, setUpdateReady] = useState(false);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const response = await fetch("./sessions", {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!response.ok) {
        if (response.status === 401) {
          try {
            localStorage.removeItem("piToken");
          } catch {
            // Igual se sigue: al olvidar el estado se pide otro.
          }
          // Un rechazo se dice, no se traga: volver a pedir el token sin
          // explicación se ve igual que un botón que no hace nada. El valor
          // intentado vuelve al campo para corregirlo, no para repetirlo de
          // memoria.
          setTokenDraft((current) => current || token);
          setAuthError("el servidor rechazó ese token — revisalo y guardá de nuevo");
          setToken("");
          return;
        }
        throw new Error(`http ${response.status}`);
      }
      const aggregate = (await response.json()) as Aggregate;
      setGroups(groupByProject(aggregate.sessions || []));
      setError("");
      setAuthError("");
    } catch {
      setError("sin conexión — revisa VPN y token");
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    let active: AbortController | null = null;
    let cancelled = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let fallbackTimer: ReturnType<typeof setInterval> | undefined;

    const stopFallback = () => {
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = undefined;
      }
    };
    const startFallback = () => {
      if (fallbackTimer) return;
      void refresh();
      fallbackTimer = setInterval(() => void refresh(), 5000);
    };
    const applyAggregate = (aggregate: Aggregate) => {
      setGroups(groupByProject(aggregate.sessions || []));
      setError("");
      setAuthError("");
    };
    const connect = async () => {
      const attempt = new AbortController();
      active = attempt;
      try {
        const response = await fetch("./events", {
          headers: { Authorization: `Bearer ${token}` },
          signal: attempt.signal
        });
        if (!response.ok || !response.body) throw new Error("events");
        stopFallback();
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const armWatchdog = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => void attempt.abort(), 25_000);
        };
        armWatchdog();
        for (;;) {
          const { value, done } = await reader.read();
          armWatchdog();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf("\n\n");
          while (boundary >= 0) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
            if (dataLine) {
              try {
                applyAggregate(JSON.parse(dataLine.slice(5).trim()) as Aggregate);
              } catch {
                // Un frame incompleto no rompe el stream; el siguiente lo corrige.
              }
            }
            boundary = buffer.indexOf("\n\n");
          }
        }
      } catch {
        // Red caída, watchdog o abort: se cae al polling y se reintenta el stream.
      } finally {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = undefined;
        }
      }
      if (cancelled) return;
      startFallback();
      retryTimer = setTimeout(() => void connect(), 3000);
    };
    void connect();
    return () => {
      cancelled = true;
      active?.abort();
      if (idleTimer) clearTimeout(idleTimer);
      if (retryTimer) clearTimeout(retryTimer);
      stopFallback();
    };
  }, [token, refresh]);

  useEffect(() => {
    // Idle prefetch: warm ./thread for unopened sessions without touching
    // visible state. Respects data-saver and 2g-class links; failures vanish.
    if (!token || selectedId) return;
    const ids = groups.flatMap((group) => group.sessions.map((s) => s.sessionId));
    const targets = pickPrefetchIds(ids, selectedId);
    if (targets.length === 0) return;
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (!shouldPrefetchConnection(conn)) return;
    let cancelled = false;
    const run = () => {
      if (cancelled || document.visibilityState === "hidden") return;
      void prefetchThreads(async (id) => {
        const params = new URLSearchParams({ sessionId: id });
        const response = await fetch(`./thread?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!response.ok) throw new Error(`http ${response.status}`);
        await response.json().catch(() => {});
      }, targets);
    };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number; cancelIdleCallback?: (h: number) => void });
    let handle: number | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    if (ric.requestIdleCallback) {
      handle = ric.requestIdleCallback(run, { timeout: 4000 });
    } else {
      fallback = setTimeout(run, 1500);
    }
    return () => {
      cancelled = true;
      if (handle !== undefined) ric.cancelIdleCallback?.(handle);
      if (fallback !== undefined) clearTimeout(fallback);
    };
  }, [token, groups, selectedId]);

  useEffect(() => {
    // The phone resumes the PWA without navigating, so without this it would
    // keep the installed shell forever: look for a new worker when returning
    // and every 15 minutes. When it takes control, reload only while hidden;
    // in use, offer one-tap Actualizar instead of yanking the screen.
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      const onControllerChange = () => {
        if (document.visibilityState === "hidden") window.location.reload();
        else setUpdateReady(true);
      };
      navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
      navigator.serviceWorker
        .register("./sw.js")
        .then((registration) => {
          registrationRef.current = registration;
          const check = () => void registration.update().catch(() => {});
          const onVisible = () => {
            if (document.visibilityState === "visible") check();
          };
          document.addEventListener("visibilitychange", onVisible);
          const timer = setInterval(check, 15 * 60 * 1000);
          cleanupUpdateFlow = () => {
            document.removeEventListener("visibilitychange", onVisible);
            clearInterval(timer);
          };
        })
        .catch(() => {});
      return () => {
        navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
        cleanupUpdateFlow();
      };
    }
    let wakeLock: { release: () => Promise<void> } | null = null;
    const keepAwake = async () => {
      try {
        const withWake = navigator as Navigator & {
          wakeLock?: { request: (kind: string) => Promise<{ release: () => Promise<void> }> };
        };
        if (withWake.wakeLock && document.visibilityState === "visible") {
          wakeLock = await withWake.wakeLock.request("screen");
        }
      } catch {
        // Sin wake lock se sigue igual; es un lujo, no un error.
      }
    };
    const onVisible = () => void keepAwake();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    void keepAwake();
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      wakeLock?.release().catch(() => {});
    };
  }, []);

  if (!token) {
    // Form/settings de la skill de Apple: etiqueta de sección arriba, un panel
    // blanco único con filas separadas por hairlines, radios y sombras de los
    // tiers con nombre y un CTA de 44px. El inset lateral sigue la convención
    // de la app (12px) para alinearse con la lista de sesiones.
    return (
      <main
        className="mx-auto w-full max-w-[52rem] px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-8 sm:px-8"
        style={rootStyle}
      >
        <h1
          data-probe="title"
          className="mt-5 text-[clamp(20px,3.4vw,26px)] font-semibold leading-[1.25] text-ink"
        >
          Tus sesiones
        </h1>
        <p data-probe="lede" className="mt-2 max-w-[52ch] text-[15px] leading-[1.6] text-ink-2">
          Esta app habla con tus sesiones de Pi. Pegá el token del dispositivo una vez y queda guardado acá.
        </p>

        <p data-probe="section-label" className="mt-7 mb-2 px-1 text-[12.5px] font-medium text-ink-3">
          Acceso
        </p>
        <div data-probe="panel" className="overflow-hidden rounded-window border border-line bg-surface shadow-card">
          <div data-probe="row" className="p-4 focus-within:bg-hover">
            <label htmlFor="tokenbox" className="block text-[14px] font-medium text-ink">
              Token del dispositivo
            </label>
            <input
              id="tokenbox"
              type="password"
              autoComplete="off"
              value={tokenDraft}
              onChange={(event) => {
                setTokenDraft(event.target.value);
                if (authError) setAuthError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") saveToken();
              }}
              placeholder="pegalo acá"
              className="mt-1.5 min-h-11 w-full bg-transparent text-[16px] leading-[1.4] text-ink caret-accent outline-none placeholder:text-ink-4"
            />
          </div>

          {authError && (
            <p
              data-probe="row"
              role="alert"
              className="border-t border-line px-4 py-3 text-[13.5px] leading-[1.5] text-red"
            >
              {authError}
            </p>
          )}

          <div data-probe="row" className="border-t border-line p-3">
            <button
              id="tokensave"
              type="button"
              onClick={saveToken}
              disabled={tokenDraft.trim().length === 0}
              className="flex h-11 w-full items-center justify-center rounded-control bg-accent text-[14px] font-semibold text-white transition-colors duration-150 enabled:active:bg-accent-ink disabled:bg-hover-2 disabled:text-ink-3"
            >
              Guardar
            </button>
          </div>
        </div>

        <p className="mt-3 px-1 text-[12.5px] leading-[1.6] text-ink-3">
          Queda en este teléfono; no se pide de nuevo.
        </p>
      </main>
    );
  }

  const allSessions = groups.flatMap((group) => group.sessions);
  const selected = selectedId ? (allSessions.find((s) => s.sessionId === selectedId) ?? null) : null;

  if (selected) {
    return (
      <main>
        {updateReady && <UpdatePill />}
        <ChatView
          sessionId={selected.sessionId}
          name={selected.name}
          activity={selected.activity}
          approvals={selected.approvals}
          token={token}
          onBack={() => setSelectedId(null)}
          provider={selected.provider}
          model={selected.model}
          models={selected.models}
          commands={selected.commands}
          peerSessions={allSessions
            .filter((s) => s.sessionId !== selected.sessionId && s.reachable)
            .map((s) => ({ sessionId: s.sessionId, name: s.name }))}
          source={selected.source}
          reachable={selected.reachable}
        />
      </main>
    );
  }

  return (
    <main
      className="mx-auto flex h-dvh w-full max-w-[52rem] flex-col overflow-y-auto pt-[max(0.75rem,env(safe-area-inset-top))]"
      style={rootStyle}
    >
      {updateReady && <UpdatePill />}
      {error !== "" && <p role="status">{error}</p>}
      {groups.length === 0 ? (
        <div className="mx-4 rounded-window border border-line bg-surface p-4 shadow-card">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Sin sesiones publicando</h2>
          <p className="mt-1 text-[12px] leading-[1.4] text-ink-2">
            Tu token funciona, pero ninguna sesión está avisando. Reinicia tus sesiones pi
            para que aparezcan aquí: cargan el aviso al arrancar.
          </p>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.name} className="pb-1 pt-1">
            <h2 className="px-4 pb-1.5 pt-2 text-[12px] font-medium uppercase tracking-wider text-ink-3 sm:px-8">
              {group.name}
            </h2>
            <TaskRows rows={group.sessions.map(toRow)} onToggleRow={(key) => setSelectedId(key)} />
          </section>
        ))
      )}
      <p className="px-1 pb-2 pt-3 text-center font-mono text-[10.5px] text-ink-3">
        v{APP_VERSION}
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
