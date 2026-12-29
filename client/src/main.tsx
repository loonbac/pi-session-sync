import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import "./motion.css";
import "./scroll.css";
import "./roam.css";
import { useVisualHeight } from "./lib/use-visual-height";
import TaskRows, { resolveHostBadge, type TaskRow } from "./components/primitives/TaskRows";
import type { ApprovalQuestion } from "./components/primitives/ApprovalCard";
import ChatView, { headerState } from "./chat";
import ThemeToggle from "./components/ThemeToggle";
import NotificationToggle from "./components/NotificationToggle";
import SubagentsPanel, { type SubagentSummary } from "./components/SubagentsPanel";
import QuotaPanel, {
  type ProviderQuotaState,
  type QuotaGroup,
  type QuotaSnapshot
} from "./components/QuotaPanel";
import WorkspacePicker from "./components/WorkspacePicker";
import WorkspacesSection from "./components/WorkspacesSection";
import PluginUpdateBanner, {
  readPluginUpdateState,
  type PluginUpdateState
} from "./components/PluginUpdateBanner";
import {
  botColorsEqual,
  loadStoredBotColors,
  reconcileBotColors,
  saveStoredBotColors
} from "./lib/bot-colors";
import {
  orderSessionsWithSubagents,
  type OrderedSession,
  type SubagentTreeNode
} from "./lib/subagent-tree";
import {
  describeCallFailure,
  normalizeWorkspacePath,
  partitionSessionsByWorkspaces,
  readCallFailure,
  type StartSessionResult,
  type Workspace,
  type WorkspaceSession
} from "./lib/workspaces";
import {
  diffSessionNotifications,
  readNotificationsState,
  showSessionNotification,
  syncPushSubscription,
  type SessionNotificationMemory
} from "./lib/notifications";
import { playNotificationSound, unlockNotificationSound } from "./lib/notification-sound";
// Plain JS shared with the daemon's static shell (typed as any here); the
// aggregate shape it consumes is covered by the server tests, not by types.
import { groupByProject, sortGroupsByOpenTime } from "../../pwa/group.js";
import { authHeaders } from "./lib/auth-headers";
import { pickPrefetchIds, prefetchThreads, shouldPrefetchConnection } from "./lib/prefetch";

type AuthState =
  | { kind: "probing" }
  | { kind: "authenticated"; mode: "token"; token: string }
  | { kind: "authenticated"; mode: "edge" }
  | { kind: "token-required"; error: string };

type SessionActivity = "starting" | "thinking" | "tooling" | "editing" | "idle" | "error" | "unknown";
type SessionSource = "published" | "attached" | "transcript";

interface SessionApproval {
  id: string;
  kind: string;
  summary: string;
  message?: string;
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
  livePartial?: { text: string; updatedAtMs: number };
  models?: { provider: string; id: string; name?: string }[];
  commands?: { name: string; description?: string; source: string }[];
  source?: SessionSource;
  reachable?: boolean;
  managed?: boolean;
  isSubagent?: boolean;
  parentSessionId?: string;
  thinkingLevel?: string;
  host?: string;
}

interface Aggregate {
  sessions: SessionSnapshot[];
  subagents: number;
  daemonHost?: string;
}

interface StartingSession extends SessionSnapshot {
  createdAtMs: number;
}

const STARTING_TIMEOUT_MS = 30_000;
const STARTING_TIMEOUT_ERROR = "la sesión no llegó a conectarse con pi — intenta de nuevo";

function isQuotaStateKind(value: unknown): value is ProviderQuotaState["kind"] {
  return value === "idle" || value === "ok" || value === "stale" || value === "error";
}

function readProviderQuotaState(value: unknown, fallbackUpdatedAt: number): ProviderQuotaState | null {
  if (!value || typeof value !== "object") return null;
  const state = value as {
    kind?: unknown;
    fetchedAt?: unknown;
    groups?: unknown;
    error?: unknown;
    attemptedAt?: unknown;
  };
  const kind = state.kind;
  if (!isQuotaStateKind(kind)) return null;
  switch (kind) {
    case "idle":
      return { kind: "idle" };
    case "ok":
      if (typeof state.fetchedAt !== "number" || !Array.isArray(state.groups)) return null;
      return {
        kind: "ok",
        fetchedAt: state.fetchedAt,
        groups: state.groups as QuotaGroup[]
      };
    case "stale":
      if (
        typeof state.fetchedAt !== "number" ||
        !Array.isArray(state.groups) ||
        typeof state.error !== "string"
      ) {
        return null;
      }
      return {
        kind: "stale",
        fetchedAt: state.fetchedAt,
        groups: state.groups as QuotaGroup[],
        error: state.error
      };
    case "error":
      if (typeof state.error !== "string") return null;
      return {
        kind: "error",
        error: state.error,
        attemptedAt: typeof state.attemptedAt === "number" ? state.attemptedAt : fallbackUpdatedAt
      };
  }
}

function readPluginUpdateErrorState(
  current: PluginUpdateState,
  attemptedAt: number,
  error: string
): PluginUpdateState {
  switch (current.kind) {
    case "idle":
    case "checking":
      return {
        kind: "error",
        attemptedAt,
        lastCheckedAt: current.lastCheckedAt,
        lastUpdatedAt: current.lastUpdatedAt,
        error,
        updates: []
      };
    case "available":
      return {
        kind: "error",
        attemptedAt,
        lastCheckedAt: current.checkedAt,
        lastUpdatedAt: current.lastUpdatedAt,
        error,
        updates: current.updates
      };
    case "updating":
      return {
        kind: "error",
        attemptedAt,
        lastCheckedAt: null,
        lastUpdatedAt: null,
        error,
        updates: current.updates
      };
    case "error":
      return {
        kind: "error",
        attemptedAt,
        lastCheckedAt: current.lastCheckedAt,
        lastUpdatedAt: current.lastUpdatedAt,
        error,
        updates: current.updates
      };
  }
}

/** Valida el sobre mínimo de `QuotaSnapshot` recibido por SSE o `./quota`. */
function readQuotaSnapshot(value: unknown): QuotaSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { updatedAt?: unknown; providers?: unknown };
  if (!raw.providers || typeof raw.providers !== "object") return null;
  const providers = raw.providers as {
    antigravity?: unknown;
    opencode?: unknown;
    workbuddy?: unknown;
  };
  const updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now();
  const antigravity = readProviderQuotaState(providers.antigravity, updatedAt);
  if (!antigravity) return null;
  // Durante el despliegue gradual un daemon previo puede no enviar `opencode` ni `workbuddy`.
  const opencode: ProviderQuotaState =
    providers.opencode !== undefined
      ? readProviderQuotaState(providers.opencode, updatedAt) ?? { kind: "idle" }
      : { kind: "idle" };
  const workbuddy: ProviderQuotaState =
    providers.workbuddy !== undefined
      ? readProviderQuotaState(providers.workbuddy, updatedAt) ?? { kind: "idle" }
      : { kind: "idle" };
  return { updatedAt, providers: { antigravity, opencode, workbuddy } };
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

function timeAgo(startedAtSeconds: number): string {
  if (!Number.isFinite(startedAtSeconds) || startedAtSeconds <= 0) return "";
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - startedAtSeconds));
  if (seconds < 60) return "ahora";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function sessionLabel(session: SessionSnapshot): string {
  const name = (session.name || "").trim();
  if (name && name.toLowerCase() !== "unnamed") return name;
  const cwd = (session.cwd || "").replace(/\/+$/, "");
  const base = cwd ? cwd.split("/").pop() || "" : "";
  return base || session.sessionId;
}

function toRow(
  session: SessionSnapshot,
  botColor?: string,
  tree?: SubagentTreeNode,
  daemonHost?: string,
  liveHosts: ReadonlyArray<string | undefined> = []
): TaskRow {
  const source = session.source ?? "published";
  const hostBadge = resolveHostBadge(session.host, daemonHost, liveHosts);
  const stateLabel =
    source === "attached"
      ? "alcanzable (silenciosa)"
      : source === "transcript"
      ? "solo lectura"
      : undefined;

  const isUnknown = session.activity === "unknown";
  const isOpen = source !== "transcript";
  const botState: TaskRow["botState"] = !isOpen
    ? undefined
    : session.approvals.length > 0
    ? "attention"
    : session.activity === "error"
    ? "error"
    : session.activity === "thinking" ||
      session.activity === "tooling" ||
      session.activity === "editing" ||
      session.activity === "starting"
    ? "working"
    : "idle";

  return {
    key: session.sessionId,
    label: sessionLabel(session),
    amount: session.activity === "starting" ? "conectando…" : timeAgo(session.startedAt) || stateLabel,
    ...(botState ? { botState, ...(botColor ? { botColor } : {}) } : {}),
    ...(tree ? { tree } : {}),
    closable: session.managed === true,
    ...(hostBadge ? { host: hostBadge } : {}),
    status:
      session.approvals.length > 0
        ? "attention"
        : isUnknown
        ? "done"
        : session.activity === "idle"
        ? "done"
        : "running",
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

function matchesSessionQuery(session: SessionSnapshot, normalizedQuery: string): boolean {
  return [session.name, session.sessionId, session.cwd, session.model, session.provider]
    .join(" ")
    .toLowerCase()
    .includes(normalizedQuery);
}

/**
 * One rail row with its git-graph tree metadata: the parent's trunk keeps
 * the parent's bot color and each child branch carries the parent color on
 * the trunk plus its own color on the node. Standalone rows get no tree, so
 * they render the exact plain layout.
 */
function toTreeRow(
  entry: OrderedSession<SessionSnapshot>,
  botColors: Record<string, string>,
  daemonHost?: string,
  liveHosts: ReadonlyArray<string | undefined> = []
): TaskRow {
  const { session, role, isLastChild, parentId } = entry;
  const color = botColors[session.sessionId];
  const parentColor = parentId != null ? botColors[parentId] : undefined;
  let tree: SubagentTreeNode | undefined;
  if (role === "parent") {
    tree = { kind: "parent", hasChildren: true, trunkColor: parentColor ?? color ?? "var(--ink-3)" };
  } else if (role === "child") {
    tree = {
      kind: "child",
      isLast: isLastChild,
      parentColor: parentColor ?? "var(--ink-3)",
      branchColor: color ?? "var(--ink-3)"
    };
  }
  return toRow(session, color, tree, daemonHost, liveHosts);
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
    <div className="update-pill-wrap">
      <button
        type="button"
        onClick={() => window.location.reload()}
        className={`update-pill${shown ? " is-in" : ""}`}
      >
        Nueva versión lista — Actualizar
      </button>
    </div>
  );
}

function App() {
  const [authState, setAuthState] = useState<AuthState>(() => {
    const initial = readToken();
    return initial ? { kind: "authenticated", mode: "token", token: initial } : { kind: "probing" };
  });
  const isAuthenticated = authState.kind === "authenticated";
  const token = authState.kind === "authenticated" && authState.mode === "token" ? authState.token : "";
  const [sessions, setSessions] = useState<SessionSnapshot[]>([]);
  const [daemonHost, setDaemonHost] = useState<string | undefined>(undefined);
  const [startingSessions, setStartingSessions] = useState<Record<string, StartingSession>>({});
  const startTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const liveSessionIdsRef = useRef<Set<string>>(new Set());
  liveSessionIdsRef.current = new Set(sessions.map((session) => session.sessionId));
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [botColors, setBotColors] = useState<Record<string, string>>(loadStoredBotColors);
  const [subagentCount, setSubagentCount] = useState(0);
  const [subagents, setSubagents] = useState<SubagentSummary[]>([]);
  const [subagentsOpen, setSubagentsOpen] = useState(false);
  const [subagentsLoading, setSubagentsLoading] = useState(false);
  const [subagentsError, setSubagentsError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [workspacesRefresh, setWorkspacesRefresh] = useState(0);
  const [quota, setQuota] = useState<QuotaSnapshot>(() => ({
    updatedAt: 0,
    providers: {
      antigravity: { kind: "idle" },
      opencode: { kind: "idle" },
      workbuddy: { kind: "idle" }
    }
  }));
  const [quotaRefreshing, setQuotaRefreshing] = useState(false);
  const [pluginUpdate, setPluginUpdate] = useState<PluginUpdateState>({
    kind: "idle",
    lastCheckedAt: null,
    lastUpdatedAt: null
  });
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(location.search).get("session") || null;
    } catch {
      return null;
    }
  });
  const selectedIdRef = useRef<string | null>(selectedId);
  const prevSessionsRef = useRef<Map<string, SessionNotificationMemory> | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 47.99rem)").matches : false
  );

  const saveToken = () => {
    const value = tokenDraft.trim();
    if (!value) return;
    try {
      localStorage.setItem("piToken", value);
    } catch {
      // Sin almacenamiento se sigue con lo que dure la sesión.
    }
    setTokenDraft("");
    setAuthState({ kind: "authenticated", mode: "token", token: value });
  };

  const applySessions = useCallback((aggregate: Aggregate) => {
    const nextSessions = aggregate.sessions || [];
    const reportedHost =
      typeof aggregate.daemonHost === "string" ? aggregate.daemonHost.trim() : "";
    setDaemonHost(reportedHost || undefined);
    setSessions(
      sortGroupsByOpenTime(groupByProject(nextSessions)).flatMap(
        (group: { name: string; sessions: SessionSnapshot[] }) => group.sessions
      )
    );
    const openIds = nextSessions
      .filter((s) => (s.source ?? "published") !== "transcript")
      .map((s) => s.sessionId);
    setBotColors((prev) => {
      const next = reconcileBotColors(prev, openIds);
      if (botColorsEqual(prev, next)) return prev;
      saveStoredBotColors(next);
      return next;
    });
    setSubagentCount(typeof aggregate.subagents === "number" ? aggregate.subagents : 0);
    setError("");
  }, []);

  useEffect(() => {
    if (authState.kind !== "probing") return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("./sessions", { cache: "no-store" });
        if (cancelled) return;
        const contentType = response.headers.get("content-type") ?? "";
        if (response.ok && contentType.includes("application/json")) {
          const aggregate = (await response.json()) as Aggregate;
          if (cancelled) return;
          if (Array.isArray(aggregate?.sessions)) {
            applySessions(aggregate);
            setAuthState({ kind: "authenticated", mode: "edge" });
            return;
          }
        }
      } catch {
        // Sin sesión en el edge o sin red: se muestra la puerta del token sin falso rechazo.
      }
      if (!cancelled) {
        setAuthState({ kind: "token-required", error: "" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authState.kind, applySessions]);

  const visualHeight = useVisualHeight();
  useEffect(() => {
    const media = window.matchMedia("(max-width: 47.99rem)");
    const onChange = () => setIsNarrow(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  const rootStyle = visualHeight ? { height: visualHeight } : undefined;
  const [updateReady, setUpdateReady] = useState(false);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);

  const refresh = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const response = await fetch("./sessions", {
        headers: authHeaders(token)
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
          if (token) {
            setTokenDraft((current) => current || token);
            setAuthState({
              kind: "token-required",
              error: "el servidor rechazó ese token — revísalo y guárdalo de nuevo"
            });
          } else {
            setAuthState({
              kind: "token-required",
              error: "la sesión expiró — recarga para autenticarte o pega un token"
            });
          }
          return;
        }
        throw new Error(`http ${response.status}`);
      }
      const aggregate = (await response.json()) as Aggregate;
      applySessions(aggregate);
    } catch {
      setError("sin conexión — revisa VPN y token");
    }
  }, [isAuthenticated, token, applySessions]);

  const fetchSubagents = useCallback(async () => {
    if (!isAuthenticated) return;
    setSubagentsLoading(true);
    try {
      const response = await fetch("./subagents?active=true&limit=40", {
        headers: authHeaders(token)
      });
      if (!response.ok) throw new Error(`http ${response.status}`);
      const payload = (await response.json()) as { subagents?: SubagentSummary[] };
      setSubagents(Array.isArray(payload.subagents) ? payload.subagents : []);
      setSubagentsError("");
    } catch {
      setSubagentsError("no se pudieron cargar los subagentes");
    } finally {
      setSubagentsLoading(false);
    }
  }, [isAuthenticated, token]);

  useEffect(() => {
    if (!isAuthenticated || !subagentsOpen) return;
    void fetchSubagents();
    const timer = setInterval(() => void fetchSubagents(), 4000);
    return () => clearInterval(timer);
  }, [isAuthenticated, subagentsOpen, subagentCount, fetchSubagents]);

  const fetchQuota = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const response = await fetch("./quota", {
        headers: authHeaders(token),
        cache: "no-store"
      });
      if (!response.ok) return;
      const snapshot = readQuotaSnapshot(await response.json());
      if (snapshot) setQuota(snapshot);
    } catch {
      // Sin ruta de cuota o sin red: el panel conserva su último estado.
    }
  }, [isAuthenticated, token]);

  const handleRefreshQuota = useCallback(async () => {    if (!isAuthenticated || quotaRefreshing) return;
    setQuotaRefreshing(true);
    try {
      const response = await fetch("./quota/refresh", {
        method: "POST",
        headers: authHeaders(token)
      });
      if (!response.ok) return;
      const snapshot = readQuotaSnapshot(await response.json());
      if (snapshot) setQuota(snapshot);
    } catch {
      // Si el daemon no puede refrescar, el panel conserva la última lectura.
    } finally {
      setQuotaRefreshing(false);
    }
  }, [isAuthenticated, token, quotaRefreshing]);

  const fetchPluginUpdate = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const response = await fetch("./plugins/status", {
        headers: authHeaders(token),
        cache: "no-store"
      });
      if (!response.ok) return;
      const state = readPluginUpdateState(await response.json());
      if (state) setPluginUpdate(state);
    } catch {
      // Sin ruta de plugins o sin red: el banner conserva su último estado.
    }
  }, [isAuthenticated, token]);

  const pluginUpdateInFlightRef = useRef(false);
  const handleApplyPluginUpdates = useCallback(async () => {
    if (!isAuthenticated || pluginUpdateInFlightRef.current) return;
    pluginUpdateInFlightRef.current = true;
    try {
      const response = await fetch("./plugins/update", {
        method: "POST",
        headers: authHeaders(token)
      });
      if (response.status === 409) { void fetchPluginUpdate(); return; }
      if (!response.ok) {
        const message = await readCallFailure(response, "no se pudieron actualizar los plugins");
        setPluginUpdate((current) => readPluginUpdateErrorState(current, Date.now(), message));
        return;
      }
      const state = readPluginUpdateState(await response.json().catch(() => null));
      if (response.status === 202) {
        if (state) setPluginUpdate(state);
        else void fetchPluginUpdate();
        return;
      }
      if (state) setPluginUpdate(state);
    } catch {
      setPluginUpdate((current) =>
        readPluginUpdateErrorState(current, Date.now(), "sin conexión — no se pudieron actualizar los plugins")
      );
    } finally {
      pluginUpdateInFlightRef.current = false;
    }
  }, [isAuthenticated, token, fetchPluginUpdate]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void fetchQuota();
    void fetchPluginUpdate();
  }, [isAuthenticated, fetchQuota, fetchPluginUpdate]);

  useEffect(() => {
    if (!isAuthenticated) return;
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
      void fetchQuota();
      void fetchPluginUpdate();
      fallbackTimer = setInterval(() => { void refresh(); void fetchPluginUpdate(); }, 5000);
    };
    const connect = async () => {
      const attempt = new AbortController();
      active = attempt;
      try {
        const response = await fetch("./events?quota=1&plugins=1", {
          headers: authHeaders(token),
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
            const eventLine = frame.split("\n").find((line) => line.startsWith("event:"));
            const eventName = eventLine ? eventLine.slice(6).trim() : "message";
            const dataLine = frame.split("\n").find((line) => line.startsWith("data:"));
            if (dataLine) {
              try {
                const payload: unknown = JSON.parse(dataLine.slice(5).trim());
                if (eventName === "quota") {
                  const snapshot = readQuotaSnapshot(payload);
                  if (snapshot) setQuota(snapshot);
                } else if (eventName === "plugins") {
                  const state = readPluginUpdateState(payload);
                  if (state) setPluginUpdate(state);
                } else {
                  applySessions(payload as Aggregate);
                }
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
  }, [isAuthenticated, token, refresh, applySessions, fetchQuota, fetchPluginUpdate]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    const liveIds = new Set(sessions.map((session) => session.sessionId));
    for (const id of Object.keys(startTimersRef.current)) {
      if (liveIds.has(id)) {
        clearTimeout(startTimersRef.current[id]);
        delete startTimersRef.current[id];
      }
    }
    setStartingSessions((current) => {
      const staleIds = Object.keys(current).filter((id) => liveIds.has(id));
      if (staleIds.length === 0) return current;
      const next = { ...current };
      for (const id of staleIds) delete next[id];
      return next;
    });
  }, [sessions]);

  useEffect(() => {
    return () => {
      for (const timer of Object.values(startTimersRef.current)) clearTimeout(timer);
      startTimersRef.current = {};
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    const flat = sessions.map((session) => ({
      sessionId: session.sessionId,
      name: sessionLabel(session),
      activity: session.activity,
      approvals: session.approvals
    }));
    const { events, nextSnapshot } = diffSessionNotifications(prevSessionsRef.current, flat, {
      activeSessionId: selectedIdRef.current,
      docVisible: typeof document !== "undefined" && document.visibilityState === "visible"
    });
    prevSessionsRef.current = nextSnapshot;
    if (events.length === 0 || readNotificationsState() !== "enabled") return;
    // Always keep local notifications active while open: shared `tag` values
    // let the OS coalesce duplicates when Web Push succeeds, and transient
    // push failures never silence in-app alerts.
    for (const event of events) {
      void showSessionNotification(event);
    }
  }, [isAuthenticated, sessions]);

  useEffect(() => unlockNotificationSound(), []);

  useEffect(() => {
    if (!isAuthenticated || readNotificationsState() !== "enabled") return;
    void syncPushSubscription(token);
  }, [isAuthenticated, token]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const payload = event.data as { type?: string; sessionId?: string; kind?: string } | null;
      if (payload?.type === "pi-sync-open-session" && typeof payload.sessionId === "string") {
        setSelectedId(payload.sessionId);
      } else if (payload?.type === "pi-sync-play-sound" && readNotificationsState() === "enabled") {
        const kind =
          payload.kind === "approval" || payload.kind === "error" || payload.kind === "done"
            ? payload.kind
            : "done";
        playNotificationSound(kind);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    // Idle prefetch: warm ./thread for unopened sessions without touching
    // visible state. Respects data-saver and 2g-class links; failures vanish.
    if (!isAuthenticated || selectedId) return;
    const ids = sessions.map((s) => s.sessionId);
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
          headers: authHeaders(token)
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
  }, [isAuthenticated, token, sessions, selectedId]);

  useEffect(() => {
    // The phone resumes the PWA without navigating, so without this it would
    // keep the installed shell forever: look for a new worker when returning
    // and every 15 minutes. When it takes control, reload only while hidden;
    // in use, offer one-tap Actualizar instead of yanking the screen.
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      let hadController = Boolean(navigator.serviceWorker.controller);
      const onControllerChange = () => {
        // First install claims the page and fires controllerchange; that is not
        // a new version, so it must not show the update pill.
        if (!hadController) {
          hadController = true;
          return;
        }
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

  switch (authState.kind) {
    case "probing":
      return <div className="roam-app" style={rootStyle} />;
    case "token-required":
      return (
        <div className="roam-app" style={rootStyle}>
          <header className="roam-topbar" style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}>
            <div className="roam-topbar-title">
              <img className="roam-app-icon" src="./icon-192.png" alt="" aria-hidden="true" />
              <span>Ressy-Agents</span>
            </div>
            <div className="roam-topbar-actions">
              <ThemeToggle />
            </div>
          </header>
          <main className="roam-auth anim-panel-enter">
            <h1
              data-probe="title"
              className="mt-5 text-[clamp(24px,3.6vw,32px)] font-semibold leading-[1.25] text-ink"
            >
              Ressy-Agents
            </h1>
            <p data-probe="lede" className="mt-2 max-w-[52ch] text-[16px] leading-[1.6] text-ink-2">
              Ressy-Agents se conecta a tus sesiones activas. Pega el token del dispositivo una vez y queda guardado aquí.
            </p>

            <p data-probe="section-label" className="mt-7 mb-2 px-1 text-[13px] font-medium text-ink-2">
              Acceso
            </p>
            <div data-probe="panel" className="overflow-hidden rounded-[12px] border border-line bg-surface shadow-card">
              <div data-probe="row" className="p-4 focus-within:bg-hover">
                <label htmlFor="tokenbox" className="block text-[15px] font-medium text-ink">
                  Token del dispositivo
                </label>
                <input
                  id="tokenbox"
                  type="password"
                  autoComplete="off"
                  value={tokenDraft}
                  onChange={(event) => {
                    setTokenDraft(event.target.value);
                    if (authState.error) setAuthState({ kind: "token-required", error: "" });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") saveToken();
                  }}
                  placeholder="pégalo aquí"
                  className="mt-1.5 min-h-11 w-full bg-transparent text-[16px] leading-[1.4] text-ink caret-accent outline-none placeholder:text-ink-3"
                />
              </div>

              {authState.error && (
                <p
                  data-probe="row"
                  role="alert"
                  className="border-t border-line px-4 py-3 text-[14px] leading-[1.5] text-red"
                >
                  {authState.error}
                </p>
              )}

              <div data-probe="row" className="border-t border-line p-3">
                <button
                  id="tokensave"
                  type="button"
                  onClick={saveToken}
                  disabled={tokenDraft.trim().length === 0}
                  className="btn-spring flex h-12 w-full items-center justify-center rounded-control bg-accent text-[15px] font-semibold text-white hover:brightness-105 enabled:active:bg-accent-ink disabled:bg-hover-2 disabled:text-ink-3"
                >
                  Guardar
                </button>
              </div>
            </div>

            <p className="mt-3 px-1 text-[14px] leading-[1.6] text-ink-3">
              Queda en este teléfono; no se pide de nuevo.
            </p>
          </main>
        </div>
      );
    case "authenticated":
      break;
  }

  const allSessions: SessionSnapshot[] = [...sessions, ...Object.values(startingSessions).filter((pending) => !sessions.some((live) => live.sessionId === pending.sessionId))];
  const openSessionIds = allSessions.map((s) => s.sessionId);
  const liveHosts = allSessions.map((s) => s.host);
  const selected = selectedId ? (allSessions.find((s) => s.sessionId === selectedId) ?? null) : null;
  const selectedHostBadge = selected
    ? resolveHostBadge(selected.host, daemonHost, liveHosts)
    : undefined;
  const selectedWorkspace = selected
    ? workspaces.find((w) => normalizeWorkspacePath(w.path) === normalizeWorkspacePath(selected.cwd)) ?? null
    : null;

  const beginOptimisticSession = (sessionId: string, workspace?: Workspace, displayName?: string) => {
    const pending: StartingSession = {
      sessionId,
      name: displayName || workspace?.name || sessionId,
      cwd: workspace?.path || "",
      provider: "",
      model: "",
      activity: "starting",
      startedAt: Math.floor(Date.now() / 1000),
      approvals: [],
      source: "published",
      managed: true,
      createdAtMs: Date.now()
    };
    setStartingSessions((current) => ({ ...current, [sessionId]: pending }));
    const previousTimer = startTimersRef.current[sessionId];
    if (previousTimer) clearTimeout(previousTimer);
    startTimersRef.current[sessionId] = setTimeout(() => {
      delete startTimersRef.current[sessionId];
      if (liveSessionIdsRef.current.has(sessionId)) return;
      setStartingSessions((current) => {
        if (!(sessionId in current)) return current;
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
      setError(STARTING_TIMEOUT_ERROR);
    }, STARTING_TIMEOUT_MS);
    setSelectedId(sessionId);
    void refresh();
  };

  const closeManagedSession = async (targetSessionId: string) => {
    try {
      const response = await fetch("./sessions/stop", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId: targetSessionId })
      });
      if (!response.ok && response.status !== 204) {
        setError(await readCallFailure(response, "no se pudo cerrar la sesión"));
        return;
      }
      setStartingSessions((current) => {
        if (!(targetSessionId in current)) return current;
        const next = { ...current };
        delete next[targetSessionId];
        return next;
      });
      setSelectedId((current) => (current === targetSessionId ? null : current));
      setWorkspacesRefresh((current) => current + 1);
      void refresh();
    } catch {
      setError("sin conexión — no se pudo cerrar la sesión");
    }
  };

  const resumeFromEmptySession = async (
    currentSessionId: string,
    workspace: Workspace,
    target: WorkspaceSession
  ): Promise<string | null> => {
    try {
      const stopRes = await fetch("./sessions/stop", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId: currentSessionId })
      });
      if (!stopRes.ok && stopRes.status !== 404) {
        return await readCallFailure(stopRes, "no se pudo cerrar la sesión vacía");
      }
      setStartingSessions((current) => {
        if (!(currentSessionId in current)) return current;
        const next = { ...current };
        delete next[currentSessionId];
        return next;
      });
      const startRes = await fetch("./sessions/start", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ workspaceId: workspace.id, resumeSessionId: target.sessionId })
      });
      if (!startRes.ok) {
        return await readCallFailure(startRes, "no se pudo retomar la sesión");
      }
      const result = (await startRes.json().catch(() => null)) as Partial<StartSessionResult> | null;
      if (!result || typeof result.sessionId !== "string" || result.sessionId === "") {
        return describeCallFailure(500, "respuesta inesperada al retomar la sesión");
      }
      beginOptimisticSession(result.sessionId, workspace, target.name);
      setWorkspacesRefresh((current) => current + 1);
      return null;
    } catch {
      return "sin conexión — no se pudo retomar la sesión";
    }
  };

  if (selected && isNarrow) {
    return (
      <main className="anim-view-enter h-dvh">
        {updateReady && <UpdatePill />}
        <ChatView
          key={selected.sessionId}
          sessionId={selected.sessionId}
          name={sessionLabel(selected)}
          activity={selected.activity}
          approvals={selected.approvals}
          livePartial={selected.livePartial}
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
          isSubagent={Boolean(selected.isSubagent)}
          hostBadge={selectedHostBadge}
          thinkingLevel={selected.thinkingLevel}
          subagentsCount={subagentCount}
          onToggleSubagents={() => setSubagentsOpen((open) => !open)}
          workspaceId={selectedWorkspace?.id}
          openSessionIds={openSessionIds}
          onResumeSession={
            selectedWorkspace
              ? (target) => resumeFromEmptySession(selected.sessionId, selectedWorkspace, target)
              : undefined
          }
        />
        {subagentsOpen && (
          <div
            className="anim-backdrop-enter fixed inset-0 z-50 flex items-start justify-center bg-black/25 px-3 pt-[max(4rem,calc(env(safe-area-inset-top)+3.5rem))] backdrop-blur-[1px]"
            onClick={() => setSubagentsOpen(false)}
          >
            <div className="anim-panel-enter w-full max-w-md" onClick={(event) => event.stopPropagation()}>
              <SubagentsPanel
                subagents={subagents}
                loading={subagentsLoading}
                error={subagentsError}
                onRefresh={() => void fetchSubagents()}
                onClose={() => setSubagentsOpen(false)}
              />
            </div>
          </div>
        )}
      </main>
    );
  }

  const normalizedQuery = query.trim().toLowerCase();
  const filteredSessions = normalizedQuery
    ? allSessions.filter((session) => matchesSessionQuery(session, normalizedQuery))
    : allSessions;
  const { byWorkspace, unmatched: unmatchedSessions } = partitionSessionsByWorkspaces<
    SessionSnapshot
  >(workspaces, filteredSessions);
  const visibleGroups: { name: string; sessions: SessionSnapshot[] }[] = sortGroupsByOpenTime(
    groupByProject(unmatchedSessions)
  );
  const hasAnySessions = allSessions.length > 0;
  const rowsByWorkspace: Record<string, TaskRow[]> = {};
  for (const { workspace, sessions: workspaceSessions } of byWorkspace) {
    if (workspaceSessions.length > 0) {
      rowsByWorkspace[workspace.id] = orderSessionsWithSubagents(workspaceSessions).map((entry) =>
        toTreeRow(entry, botColors, daemonHost, liveHosts)
      );
    }
  }
  const showSearchEmpty =
    normalizedQuery !== "" &&
    visibleGroups.length === 0 &&
    byWorkspace.every((entry) => entry.sessions.length === 0) &&
    !workspaces.some((workspace) =>
      `${workspace.name} ${workspace.path}`.toLowerCase().includes(normalizedQuery)
    );

  return (
    <div className="roam-app" style={rootStyle}>
      {updateReady && <UpdatePill />}
      <div className="roam-body">
        <nav aria-label="Sesiones" className="roam-rail">
          <div className="roam-rail-head">
            <div className="roam-topbar-title">
              <img className="roam-app-icon" src="./icon-192.png" alt="" aria-hidden="true" />
              <span>Ressy-Agents</span>
            </div>
            <div className="ml-auto">
              <NotificationToggle token={token} />
            </div>
          </div>
          <div className="roam-rail-scroll min-h-0 flex-1 overflow-y-auto">
            <div className="roam-rail-actions">
            <button
              type="button"
              className="roam-line has-lead"
              onClick={() => setPickerOpen(true)}
            >
              <span className="roam-lead" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                  <path d="M12 11v6M9 14h6" />
                </svg>
              </span>
              <span className="roam-name">Nuevo workspace</span>
            </button>
            <button
              type="button"
              className="roam-line has-lead"
              aria-expanded={subagentsOpen}
              onClick={() => setSubagentsOpen((open) => !open)}
            >
              <span className="roam-lead" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="7" height="7" rx="1.5" />
                  <rect x="14" y="4" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </span>
              <span className="roam-name">Subagentes</span>
              {subagentCount > 0 && (
                <span className="roam-end">
                  <span className="roam-dot roam-dot-info" aria-hidden="true" />
                  <span className="roam-end-text">{subagentCount}</span>
                </span>
              )}
            </button>
            <label className="roam-search">
              <span className="roam-lead" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
              </span>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Buscar"
                aria-label="Buscar sesiones"
              />
            </label>
          </div>
          {error !== "" && (
            <p role="status" className="px-3.5 pt-2 text-[13px] text-ink-2">
              {error}
            </p>
          )}
          <PluginUpdateBanner state={pluginUpdate} onUpdate={() => void handleApplyPluginUpdates()} />
          <WorkspacesSection
            token={token}
            refreshKey={workspacesRefresh}
            pluginsUpdating={pluginUpdate.kind === "updating"}
            onWorkspacesChange={setWorkspaces}
            rowsByWorkspace={rowsByWorkspace}
            openSessionIds={openSessionIds}
            selectedId={selectedId}
            onSelectSession={setSelectedId}
            onCloseSession={closeManagedSession}
            query={query}
            onStarted={(sessionId, workspace) => beginOptimisticSession(sessionId, workspace)}
            onChanged={() => setWorkspacesRefresh((current) => current + 1)}
          />
          <div className="roam-browse">
            {!hasAnySessions ? (
              <div className="roam-empty">
                <h2 className="roam-empty-title">Sin sesiones publicando</h2>
                <p className="roam-empty-text">
                  Crea un workspace y pulsa «Nueva sesión» para abrir una pi aquí; también puedes
                  reanudar una sesión previa. Si ya tenías una abierta, reinicia tus sesiones pi
                  para que aparezcan.
                </p>
              </div>
            ) : showSearchEmpty ? (
              <div className="roam-empty">
                <h2 className="roam-empty-title">Sin resultados</h2>
                <p className="roam-empty-text">Ninguna sesión coincide con «{query.trim()}».</p>
              </div>
            ) : (
              visibleGroups.length > 0 && (
                <ul className="flex flex-col gap-1 px-2.5">
                  {visibleGroups.map((group) => {
                    const collapsed = Boolean(collapsedGroups[group.name]);
                    return (
                      <li
                        key={group.name}
                        className="workspace-row rounded-[10px] border border-line bg-surface"
                      >
                        <h2 className="sr-only text-[12px]">{group.name}</h2>
                        <div className="flex items-center gap-1 pr-1">
                          <button
                            type="button"
                            className="roam-line has-fold"
                            aria-expanded={!collapsed}
                            onClick={() =>
                              setCollapsedGroups((previous) => ({
                                ...previous,
                                [group.name]: !previous[group.name]
                              }))
                            }
                          >
                            <span className="roam-fold" aria-hidden="true">
                              <span className="roam-fold-icon">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                                </svg>
                              </span>
                              <span className="roam-fold-chevron">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M6 9l6 6 6-6" />
                                </svg>
                              </span>
                            </span>
                            <span className="roam-name">{group.name}</span>
                          </button>
                        </div>
                        {!collapsed && (
                          <div className="workspace-sessions border-t border-line">
                            <TaskRows
                              rows={orderSessionsWithSubagents(group.sessions).map((entry) =>
                                toTreeRow(entry, botColors, daemonHost, liveHosts)
                              )}
                              selectedKey={selectedId}
                              onToggleRow={(key) => setSelectedId(key)}
                              onCloseRow={closeManagedSession}
                            />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )
            )}
          </div>
          </div>
          <footer className="roam-foot">
            <div className="roam-foot-theme">
              <ThemeToggle />
            </div>
          </footer>
          <div className="roam-quota-footer flex-shrink-0">
            <QuotaPanel
              antigravity={quota.providers.antigravity}
              opencode={quota.providers.opencode}
              workbuddy={quota.providers.workbuddy}
              refreshing={quotaRefreshing}
              onRefresh={handleRefreshQuota}
            />
          </div>
        </nav>
        <div className="roam-desktop-main relative">
          <header className="roam-main-topbar">
            {selected ? (
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-[16px] font-medium text-ink">{sessionLabel(selected)}</h2>
                  {selected.isSubagent && <span className="roam-subagent-badge">Subagente</span>}
                  {selectedHostBadge && <span className="roam-host-badge">{selectedHostBadge}</span>}
                  {selected.isSubagent && selected.model && selected.model !== "unknown" && (
                    <span className="truncate text-[12px] text-ink-3">
                      {selected.provider && selected.provider !== "unknown"
                        ? `${selected.provider}/${selected.model}`
                        : selected.model}
                      {selected.thinkingLevel ? ` · ${selected.thinkingLevel}` : ""}
                    </span>
                  )}
                </div>
                {headerState(selected.activity, selected.source, selected.reachable) !== "" && (
                  <p className="truncate text-[13px] text-ink-3">
                    {headerState(selected.activity, selected.source, selected.reachable)}
                  </p>
                )}
              </div>
            ) : (
              <div className="min-w-0 flex-1" />
            )}
            <button
              type="button"
              aria-expanded={subagentsOpen}
              onClick={() => setSubagentsOpen((open) => !open)}
              className="btn-spring ml-auto inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-line bg-surface px-2.5 text-[13px] text-ink hover:bg-hover"
            >
              <span>Subagentes</span>
              {subagentCount > 0 && (
                <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-accent-tint px-1.5 text-[11px] font-medium tabular-nums text-accent-ink">
                  {subagentCount}
                </span>
              )}
            </button>
          </header>
          {subagentsOpen && (
            <div className="anim-panel-enter absolute right-4 top-[72px] z-40 w-[min(24rem,calc(100%-2rem))]">
              <SubagentsPanel
                subagents={subagents}
                loading={subagentsLoading}
                error={subagentsError}
                onRefresh={() => void fetchSubagents()}
                onClose={() => setSubagentsOpen(false)}
              />
            </div>
          )}
          {!selected && <div className="roam-main-empty">Elige una sesión del panel izquierdo</div>}
          {selected && (
            <ChatView
              key={selected.sessionId}
              sessionId={selected.sessionId}
              name={sessionLabel(selected)}
              activity={selected.activity}
              approvals={selected.approvals}
              livePartial={selected.livePartial}
              token={token}
              onBack={() => setSelectedId(null)}
              embedded
              provider={selected.provider}
              model={selected.model}
              models={selected.models}
              commands={selected.commands}
              peerSessions={allSessions
                .filter((s) => s.sessionId !== selected.sessionId && s.reachable)
                .map((s) => ({ sessionId: s.sessionId, name: s.name }))}
              source={selected.source}
              reachable={selected.reachable}
              isSubagent={Boolean(selected.isSubagent)}
              hostBadge={selectedHostBadge}
              thinkingLevel={selected.thinkingLevel}
              workspaceId={selectedWorkspace?.id}
              openSessionIds={openSessionIds}
              onResumeSession={
                selectedWorkspace
                  ? (target) => resumeFromEmptySession(selected.sessionId, selectedWorkspace, target)
                  : undefined
              }
            />
          )}
        </div>
      </div>
      {pickerOpen && (
        <WorkspacePicker
          token={token}
          onClose={() => setPickerOpen(false)}
          onCreated={() => setWorkspacesRefresh((current) => current + 1)}
        />
      )}
      {isNarrow && subagentsOpen && (
        <div
          className="anim-backdrop-enter fixed inset-0 z-50 flex items-start justify-center bg-black/25 px-3 pt-[max(4rem,calc(env(safe-area-inset-top)+3.5rem))] backdrop-blur-[1px]"
          onClick={() => setSubagentsOpen(false)}
        >
          <div className="anim-panel-enter w-full max-w-md" onClick={(event) => event.stopPropagation()}>
            <SubagentsPanel
              subagents={subagents}
              loading={subagentsLoading}
              error={subagentsError}
              onRefresh={() => void fetchSubagents()}
              onClose={() => setSubagentsOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
