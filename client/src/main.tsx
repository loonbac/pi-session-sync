import { StrictMode, Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./tokens.css";
import "./motion.css";
import "./scroll.css";
import "./roam.css";
import { useVisualHeight } from "./lib/use-visual-height";
import { withViewTransition } from "./lib/view-transition";
import TaskRows, { resolveHostBadge, type TaskRow } from "./components/primitives/TaskRows";
import InlineAlert from "./components/primitives/InlineAlert";
import ToastViewport from "./components/primitives/ToastViewport";
import { pushToast } from "./lib/toast";
import type { ApprovalQuestion } from "./components/primitives/ApprovalCard";
import ChatView, { headerState } from "./chat";
import ThemeToggle from "./components/ThemeToggle";
import SettingsMenu from "./components/SettingsMenu";
import { initialWallpaperId, resolveWallpaper, storeWallpaperId } from "./lib/wallpapers";
import NotificationToggle from "./components/NotificationToggle";
const EngramView = lazy(() => import("./components/EngramView"));
import QuotaPanel, {
  type ProviderQuotaState,
  type QuotaGroup,
  type QuotaSnapshot
} from "./components/QuotaPanel";
import WorkspacePicker from "./components/WorkspacePicker";
import ErrorBoundary from "./components/ErrorBoundary";
import {
  createClientErrorReporter,
  extractErrorDetails,
  type ClientErrorReporter
} from "./lib/client-error-reporter";
import { APP_VERSION } from "./version";
const WorkspaceGitDrawer = lazy(() => import("./components/WorkspaceGitDrawer"));
const WorkspaceFilesDrawer = lazy(() => import("./components/WorkspaceFilesDrawer"));
const BrowserPanel = lazy(() => import("./components/BrowserPanel"));
import WorkspacesSection from "./components/WorkspacesSection";
import HomeView, { type HomeAgentInfo, type HomeNotification } from "./components/HomeView";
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
  homeAgent?: boolean;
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

/**
 * Boot entrance: skeleton of the real shell (rail + chat + todo sidebar
 * geometry with
 * invisible placeholder text) shown until the first aggregate is applied,
 * then cross-faded out via View Transition. The token gate skips it.
 */
function BootSkeletonScreen() {
  return (
    <div className="anim-panel-enter fixed inset-0 z-[90] flex bg-canvas" role="status" aria-label="Cargando Ressy-Agents">
      <aside className="hidden w-[304px] shrink-0 flex-col border-r border-line bg-canvas md:flex" aria-hidden="true">
        {/* Rail header (matches .roam-rail-head 64px) */}
        <div className="flex min-h-[64px] shrink-0 items-center justify-between border-b border-line px-4">
          <div className="flex items-center gap-2.5">
            <span className="relative size-6 shrink-0">
              <span className="anim-skeleton absolute inset-0 rounded-[6px]" />
            </span>
            <span className="relative">
              <span className="anim-skeleton absolute inset-0 rounded-[6px]" />
              <span className="invisible relative text-[15px] font-semibold leading-snug">Ressy-Agents</span>
            </span>
          </div>
          <span className="relative size-8 shrink-0">
            <span className="anim-skeleton absolute inset-0 rounded-control" />
          </span>
        </div>

        {/* Rail body: Inicio + Workspaces (no removed search/actions) */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-2.5">
          <div className="flex min-h-11 items-center gap-2.5 rounded-[8px] bg-surface px-2.5">
            <span className="relative size-5 shrink-0">
              <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
            </span>
            <span className="relative w-16">
              <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
              <span className="invisible relative text-[14px] font-medium leading-snug">Inicio</span>
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="relative ml-1 w-20">
              <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
              <span className="invisible relative text-[12px] font-medium leading-snug">Workspaces</span>
            </span>
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex min-h-11 items-center gap-1 rounded-[10px] border border-line bg-surface pr-1">
                <span className="flex size-11 shrink-0 items-center justify-center">
                  <span className="relative h-3.5 w-2.5">
                    <span className="anim-skeleton absolute inset-0 rounded-[2px]" />
                  </span>
                </span>
                <span className="relative size-5 shrink-0">
                  <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
                </span>
                <span className={`relative mx-1.5 min-w-0 flex-1 ${row === 1 ? "max-w-[96px]" : "max-w-[120px]"}`}>
                  <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
                  <span className="invisible relative block truncate text-[14px] font-medium leading-snug">workspace</span>
                </span>
                <span className="flex size-11 shrink-0 items-center justify-center">
                  <span className="relative size-5">
                    <span className="anim-skeleton absolute inset-0 rounded-control" />
                  </span>
                </span>
                <span className="flex size-11 shrink-0 items-center justify-center">
                  <span className="relative size-5">
                    <span className="anim-skeleton absolute inset-0 rounded-control" />
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Unified footer bar: Uso ⌃ + ThemeToggle */}
        <div className="mt-auto flex items-center justify-between border-t border-line px-3 py-2">
          <span className="relative w-16">
            <span className="anim-skeleton absolute inset-0 rounded-[6px]" />
            <span className="invisible relative px-1.5 py-1 text-[13px] leading-snug">Uso ⌃</span>
          </span>
          <span className="relative size-8 shrink-0">
            <span className="anim-skeleton absolute inset-0 rounded-full" />
          </span>
        </div>
      </aside>

      {/* Main pane with reserved 64px .roam-main-topbar */}
      <main className="flex min-w-0 flex-1 flex-col" aria-hidden="true">
        <div className="flex min-h-[64px] shrink-0 flex-col justify-center gap-1 border-b border-line px-4">
          <span className="relative w-36">
            <span className="anim-skeleton absolute inset-0 rounded-[6px]" />
            <span className="invisible relative text-[15px] font-semibold leading-snug">Sesión activa</span>
          </span>
          <span className="relative w-52">
            <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
            <span className="invisible relative text-[13px] leading-snug">Estado actual de la sesión</span>
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <div className="flex justify-end pl-6 sm:pl-12">
            <div className="relative max-w-[min(90%,40rem)] sm:max-w-[min(80%,40rem)]">
              <div className="anim-skeleton absolute inset-0 rounded-[14px]" />
              <p className="invisible relative px-4 py-2.5 text-[17px] leading-[1.45]">Mensaje anterior del usuario ocupando su lugar real</p>
            </div>
          </div>
          <div className="flex flex-col gap-1.5 pr-6 sm:pr-12">
            <div className="relative">
              <div className="anim-skeleton absolute inset-0 rounded-[6px]" />
              <p className="invisible relative px-1 py-0.5 text-[17px] leading-[1.6]">Primera línea completa de la respuesta del asistente ocupando su lugar</p>
            </div>
            <div className="relative">
              <div className="anim-skeleton absolute inset-0 rounded-[6px]" />
              <p className="invisible relative px-1 py-0.5 text-[17px] leading-[1.6]">Segunda línea también completa con más texto invisible de relleno</p>
            </div>
            <div className="relative w-1/2">
              <div className="anim-skeleton absolute inset-0 rounded-[6px]" />
              <p className="invisible relative px-1 py-0.5 text-[17px] leading-[1.6]">corta</p>
            </div>
          </div>
          {/* Stacked composer skeleton matching PromptBar */}
          <div className="mt-auto flex flex-col gap-2 rounded-[16px] border border-line bg-surface p-3">
            <span className="relative w-48">
              <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
              <span className="invisible relative text-[15px] leading-snug">Escribe un mensaje…</span>
            </span>
            <div className="flex items-center justify-between pt-1">
              <div className="flex items-center gap-1.5">
                <span className="relative size-7">
                  <span className="anim-skeleton absolute inset-0 rounded-control" />
                </span>
                <span className="relative h-7 w-24">
                  <span className="anim-skeleton absolute inset-0 rounded-control" />
                </span>
              </div>
              <span className="relative size-7">
                <span className="anim-skeleton absolute inset-0 rounded-full" />
              </span>
            </div>
          </div>
        </div>
      </main>
      {/* Right todo sidebar slot reserved by default: without it the chat
          column is centered in the full width during boot and jumps
          sideways when the loaded session shows its sidebar. */}
      <aside className="hidden w-80 shrink-0 flex-col gap-2 border-l border-line p-3 md:flex" aria-hidden="true">
        <div className="mb-0.5 flex items-center gap-2 px-1 py-1">
          <span className="relative w-14">
            <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
            <span className="invisible relative text-[13px] font-medium leading-snug">Tareas</span>
          </span>
          <span className="relative w-8">
            <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
            <span className="invisible relative text-[13px] leading-snug">1/3</span>
          </span>
        </div>
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex min-h-11 items-center gap-2.5 rounded-[14px] bg-surface px-2.5 shadow-card">
            <span className="relative size-6 shrink-0">
              <span className="anim-skeleton absolute inset-0 rounded-full" />
            </span>
            <span className={`relative min-w-0 flex-1 ${row === 1 ? "max-w-[130px]" : "max-w-[165px]"}`}>
              <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
              <span className="invisible relative block truncate text-[13.5px] leading-snug">tarea en curso…</span>
            </span>
            <span className="relative ml-auto w-12 shrink-0">
              <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
              <span className="invisible relative text-[12px] leading-snug">Hecha</span>
            </span>
          </div>
        ))}
      </aside>
    </div>
  );
}

interface ClientErrorBridge {
  reporter: ClientErrorReporter;
  onTokenChange: (token: string) => void;
  onSessionIdChange: (sessionId: string | null) => void;
}

const ClientErrorContext = createContext<ClientErrorBridge | null>(null);

function App() {
  const errorBridge = useContext(ClientErrorContext);
  const handleClientError = useCallback(
    (input: Parameters<ClientErrorReporter["report"]>[0]) => {
      void errorBridge?.reporter.report(input);
    },
    [errorBridge]
  );
  const [authState, setAuthState] = useState<AuthState>(() => {
    const initial = readToken();
    return initial ? { kind: "authenticated", mode: "token", token: initial } : { kind: "probing" };
  });
  const isAuthenticated = authState.kind === "authenticated";
  const token = authState.kind === "authenticated" && authState.mode === "token" ? authState.token : "";
  const [sessions, setSessions] = useState<SessionSnapshot[]>([]);
  const [bootReady, setBootReady] = useState(false);
  const bootReadyRef = useRef(false);
  const [daemonHost, setDaemonHost] = useState<string | undefined>(undefined);
  const [startingSessions, setStartingSessions] = useState<Record<string, StartingSession>>({});
  const startTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const liveSessionIdsRef = useRef<Set<string>>(new Set());
  liveSessionIdsRef.current = new Set(sessions.map((session) => session.sessionId));
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [botColors, setBotColors] = useState<Record<string, string>>(loadStoredBotColors);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [gitWorkspace, setGitWorkspace] = useState<Workspace | null>(null);
  const [filesWorkspace, setFilesWorkspace] = useState<Workspace | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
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
  const [wallpaperId, setWallpaperId] = useState<string>(() => initialWallpaperId());
  const selectWallpaper = useCallback((id: string) => {
    setWallpaperId(id);
    storeWallpaperId(id);
  }, []);
  const [pluginUpdate, setPluginUpdate] = useState<PluginUpdateState>({
    kind: "idle",
    lastCheckedAt: null,
    lastUpdatedAt: null
  });
  const [homeAgent, setHomeAgent] = useState<HomeAgentInfo>({ sessionId: null, live: false });
  const [homeNotifications, setHomeNotifications] = useState<HomeNotification[]>([]);
  const pushHomeNotification = useCallback((entry: Omit<HomeNotification, "id" | "at">) => {
    setHomeNotifications((current) =>
      [
        {
          ...entry,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          at: Date.now()
        },
        ...current
      ].slice(0, 20)
    );
  }, []);
  const [error, setError] = useState("");
  type MainView =
    | { kind: "empty" }
    | { kind: "home" }
    | { kind: "session"; sessionId: string }
    | { kind: "engram" };
  const [mainView, setMainView] = useState<MainView>(() => {
    try {
      const fromUrl = new URLSearchParams(location.search).get("session");
      return fromUrl ? { kind: "session", sessionId: fromUrl } : { kind: "empty" };
    } catch {
      return { kind: "empty" };
    }
  });
  const selectedId = mainView.kind === "session" ? mainView.sessionId : null;
  const setSelectedId = useCallback(
    (next: string | null | ((current: string | null) => string | null)) => {
      withViewTransition(() => {
        setMainView((prev) => {
          const currentId = prev.kind === "session" ? prev.sessionId : null;
          const resolved = typeof next === "function" ? next(currentId) : next;
          if (resolved) return { kind: "session", sessionId: resolved };
          return prev.kind === "engram" ? prev : { kind: "empty" };
        });
      });
    },
    []
  );
  const selectedIdRef = useRef<string | null>(selectedId);
  const prevSessionsRef = useRef<Map<string, SessionNotificationMemory> | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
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
    withViewTransition(() => {
      setTokenDraft("");
      setAuthState({ kind: "authenticated", mode: "token", token: value });
    });
  };

  const applySessions = useCallback((aggregate: Aggregate) => {
    const apply = () => {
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
    setError("");
    if (!bootReadyRef.current) {
      bootReadyRef.current = true;
      setBootReady(true);
    }
    };
    if (bootReadyRef.current) apply();
    else withViewTransition(apply);
  }, []);

  // If the first aggregate never arrives (daemon down), leave the boot
  // skeleton after a grace period so the error surfaces in the real UI.
  useEffect(() => {
    if (!isAuthenticated) return;
    const timer = setTimeout(() => {
      if (!bootReadyRef.current) {
        bootReadyRef.current = true;
        withViewTransition(() => setBootReady(true));
      }
    }, 4000);
    return () => clearTimeout(timer);
  }, [isAuthenticated]);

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

  const refreshHomeAgent = useCallback(async () => {
    // Con Cloudflare Access el token es "" y autentica la cookie: no abortar.
    if (!isAuthenticated) return;
    try {
      const response = await fetch("./home-agent", { headers: authHeaders(token) });
      if (!response.ok) return;
      const data = (await response.json()) as { sessionId?: unknown; live?: unknown; conversations?: unknown };
      const conversations = Array.isArray(data.conversations)
        ? data.conversations.flatMap((entry) =>
            entry && typeof entry === "object" && typeof (entry as { sessionId?: unknown }).sessionId === "string"
              ? [
                  {
                    sessionId: (entry as { sessionId: string }).sessionId,
                    live: (entry as { live?: unknown }).live === true,
                    name:
                      typeof (entry as { name?: unknown }).name === "string"
                        ? (entry as { name: string }).name
                        : undefined,
                    updatedAt:
                      typeof (entry as { updatedAt?: unknown }).updatedAt === "number"
                        ? (entry as { updatedAt: number }).updatedAt
                        : undefined,
                    mode:
                      (entry as { mode?: unknown }).mode === "close-on-switch"
                        ? ("close-on-switch" as const)
                        : ("persistent" as const)
                  }
                ]
              : []
          )
        : [];
      setHomeAgent({
        sessionId: typeof data.sessionId === "string" ? data.sessionId : null,
        live: data.live === true,
        conversations
      });
    } catch {
      // Sin estado legible, Inicio simplemente no anuncia al agente todavía.
    }
  }, [token, isAuthenticated]);

  useEffect(() => {
    void refreshHomeAgent();
  }, [refreshHomeAgent]);

  const setHomeConversationMode = useCallback(
    async (sessionId: string, mode: "persistent" | "close-on-switch") => {
      try {
        const response = await fetch("./home-agent/mode", {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders(token) },
          body: JSON.stringify({ sessionId, mode })
        });
        if (!response.ok) throw new Error(`home-agent/mode ${response.status}`);
        await refreshHomeAgent();
      } catch {
        pushToast("no se pudo guardar el modo de la sesión", "error");
      }
    },
    [token, refreshHomeAgent]
  );


  useEffect(() => {
    if (mainView.kind === "empty" || mainView.kind === "home") void refreshHomeAgent();
  }, [mainView.kind, refreshHomeAgent]);

  const prevPluginKindRef = useRef(pluginUpdate.kind);
  useEffect(() => {
    const prev = prevPluginKindRef.current;
    prevPluginKindRef.current = pluginUpdate.kind;
    if (prev === pluginUpdate.kind) return;
    if (pluginUpdate.kind === "available") {
      pushHomeNotification({
        title: "Actualización de plugins disponible",
        body: pluginUpdate.updates.map((update) => update.name).join(", ")
      });
    } else if (pluginUpdate.kind === "error") {
      pushHomeNotification({ title: "La actualización de plugins falló", body: pluginUpdate.error });
    } else if (pluginUpdate.kind === "updating") {
      pushHomeNotification({
        title: "Actualizando plugins",
        body: "Las sesiones gestionadas se reabren al terminar."
      });
    }
  }, [pluginUpdate, pushHomeNotification]);

  const prevUpdateReadyRef = useRef(updateReady);
  useEffect(() => {
    const prev = prevUpdateReadyRef.current;
    prevUpdateReadyRef.current = updateReady;
    if (!prev && updateReady) {
      pushHomeNotification({
        title: "Nueva versión de la app lista",
        body: "Recarga para actualizar la PWA."
      });
    }
  }, [updateReady, pushHomeNotification]);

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
      } catch (err) {
        // Red caída, watchdog o abort: se cae al polling y se reintenta el stream.
        if (!cancelled) {
          const detail = extractErrorDetails(err);
          void errorBridge?.reporter.report({
            kind: "network",
            message: detail.message,
            context: { endpoint: "/events" }
          });
        }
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
  }, [isAuthenticated, token, refresh, applySessions, fetchQuota, fetchPluginUpdate, errorBridge]);

  useEffect(() => {
    errorBridge?.onTokenChange(token);
  }, [token, errorBridge]);

  useEffect(() => {
    if (isAuthenticated) {
      void errorBridge?.reporter.flushPending();
    }
  }, [isAuthenticated, errorBridge]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
    errorBridge?.onSessionIdChange(selectedId);
  }, [selectedId, errorBridge]);

  const prevSelectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevSelectedIdRef.current;
    prevSelectedIdRef.current = selectedId;
    if (!prev || prev === selectedId) return;
    const mode =
      (homeAgent.conversations ?? []).find((c) => c.sessionId === prev)?.mode ?? "persistent";
    if (mode !== "close-on-switch") return;
    void fetch("./sessions/stop", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(token) },
      body: JSON.stringify({ sessionId: prev })
    }).catch(() => {
      pushToast("no se pudo cerrar la sesión anterior", "error");
    });
  }, [selectedId, homeAgent.conversations, token]);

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
    // "done" events still notify at OS level below, but they are noise in
    // Inicio: a finished turn needs no action and does not belong in the feed.
    const feedEvents = events.filter((event) => event.kind !== "done");
    if (feedEvents.length > 0) {
      setHomeNotifications((current) =>
        [
          ...feedEvents
            .slice()
            .reverse()
            .map((event) => ({
              id: `${event.tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              at: Date.now(),
              title: event.title,
              body: event.body,
              sessionId: event.sessionId,
              kind: event.kind
            })),
          ...current
        ].slice(0, 20)
      );
    }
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
            <div className="roam-topbar-actions flex items-center gap-1">
              <SettingsMenu wallpaperId={wallpaperId} onSelectWallpaper={selectWallpaper} />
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
                  placeholder="Pégalo aquí"
                  className="mt-1.5 min-h-11 w-full bg-transparent text-[16px] leading-[1.4] text-ink caret-accent outline-none placeholder:text-ink-3"
                />
              </div>

              {authState.error && (
                <div data-probe="row" className="border-t border-line p-3">
                  <InlineAlert role="alert" message={authState.error} />
                </div>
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
      pushToast(STARTING_TIMEOUT_ERROR, "error");
    }, STARTING_TIMEOUT_MS);
    setSelectedId(sessionId);
    void refresh();
  };

  const closeManagedSession = async (targetSessionId: string) => {
    // Deselect immediately: the user already held the row to close it; don't
    // strand them on the dying session while the stop round-trips. On failure
    // the refresh below brings the row back with an error toast.
    setSelectedId((current) => (current === targetSessionId ? null : current));
    try {
      const response = await fetch("./sessions/stop", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId: targetSessionId })
      });
      if (!response.ok && response.status !== 204) {
        pushToast(await readCallFailure(response, "no se pudo cerrar la sesión"), "error");
        return;
      }
      setStartingSessions((current) => {
        if (!(targetSessionId in current)) return current;
        const next = { ...current };
        delete next[targetSessionId];
        return next;
      });
      setWorkspacesRefresh((current) => current + 1);
      void refresh();
    } catch {
      pushToast("sin conexión — no se pudo cerrar la sesión", "error");
    }
  };

  const resumeFromEmptySession = async (
    currentSessionId: string,
    workspace: Workspace,
    target: WorkspaceSession
  ): Promise<string | null> => {
    // Optimistic switch: target id/name are already known, so move to the
    // resumed session now and run stop+start in the background instead of
    // stranding the user on the empty session across both round trips.
    beginOptimisticSession(target.sessionId, workspace, target.name);
    const cancelOptimistic = () => {
      setStartingSessions((current) => {
        if (!(target.sessionId in current)) return current;
        const next = { ...current };
        delete next[target.sessionId];
        return next;
      });
    };
    try {
      const stopRes = await fetch("./sessions/stop", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId: currentSessionId })
      });
      if (!stopRes.ok && stopRes.status !== 404) {
        cancelOptimistic();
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
        cancelOptimistic();
        return await readCallFailure(startRes, "no se pudo retomar la sesión");
      }
      const result = (await startRes.json().catch(() => null)) as Partial<StartSessionResult> | null;
      if (!result || typeof result.sessionId !== "string" || result.sessionId === "") {
        cancelOptimistic();
        return describeCallFailure(500, "respuesta inesperada al retomar la sesión");
      }
      if (result.sessionId !== target.sessionId) {
        beginOptimisticSession(result.sessionId, workspace, target.name);
      }
      setWorkspacesRefresh((current) => current + 1);
      return null;
    } catch {
      cancelOptimistic();
      return "sin conexión — no se pudo retomar la sesión";
    }
  };

  if (mainView.kind === "engram" && isNarrow) {
    return (
      <main className="anim-view-enter flex h-full w-full flex-col overflow-hidden bg-canvas" style={rootStyle}>
        <Suspense fallback={null}>
          <EngramView token={token} onBack={() => withViewTransition(() => setMainView({ kind: "empty" }))} />
        </Suspense>
      </main>
    );
  }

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
          workspaceId={selectedWorkspace?.id}
          openSessionIds={openSessionIds}
          onOpenGit={selectedWorkspace ? () => setGitWorkspace(selectedWorkspace) : undefined}
          onOpenFiles={selectedWorkspace ? () => setFilesWorkspace(selectedWorkspace) : undefined}
          browserOpen={browserOpen}
          onToggleBrowser={() => setBrowserOpen((open) => !open)}
          onResumeSession={
            selectedWorkspace
              ? (target) => resumeFromEmptySession(selected.sessionId, selectedWorkspace, target)
              : undefined
          }
          onClientError={handleClientError}
        />
        {gitWorkspace && (
          <Suspense fallback={null}>
            <WorkspaceGitDrawer
              workspace={gitWorkspace}
              token={token}
              onClose={() => setGitWorkspace(null)}
            />
          </Suspense>
        )}
        {filesWorkspace && (
          <Suspense fallback={null}>
            <WorkspaceFilesDrawer
              workspace={filesWorkspace}
              token={token}
              onClose={() => setFilesWorkspace(null)}
            />
          </Suspense>
        )}
        {browserOpen && (
          <Suspense fallback={null}>
            <BrowserPanel token={token} narrow onClose={() => setBrowserOpen(false)} />
          </Suspense>
        )}
      </main>
    );
  }

  const { byWorkspace, unmatched: unmatchedSessions } = partitionSessionsByWorkspaces<SessionSnapshot>(
    workspaces,
    allSessions
  );
  // El agente de Inicio no es un workspace: sus sesiones (marcadas por el
  // daemon o en la lista persistida) nunca aparecen en el panel lateral.
  const homeConversationIds = new Set((homeAgent.conversations ?? []).map((c) => c.sessionId));
  const isHomeAgentSession = (session: SessionSnapshot): boolean =>
    session.homeAgent === true || homeConversationIds.has(session.sessionId);
  const visibleGroups: { name: string; sessions: SessionSnapshot[] }[] = sortGroupsByOpenTime(
    groupByProject(unmatchedSessions.filter((session) => !isHomeAgentSession(session)))
  );
  const hasAnySessions = allSessions.some((session) => !isHomeAgentSession(session));
  // Conversaciones anteriores en Inicio: solo conversaciones del agente
  // libre (ids persistidos por el daemon), nunca sesiones publicadas desde
  // otro host aunque su cwd no caiga en ningún workspace.
  const liveHomeIds = new Set(
    allSessions.filter((session) => isHomeAgentSession(session)).map((session) => session.sessionId)
  );
  const offlineHomeConversations = (homeAgent.conversations ?? [])
    .filter((conversation) => !liveHomeIds.has(conversation.sessionId))
    .map((conversation) => ({
      sessionId: conversation.sessionId,
      name: conversation.name?.trim() ? conversation.name : "Conversación anterior",
      at: conversation.updatedAt
        ? conversation.updatedAt < 1_000_000_000_000
          ? conversation.updatedAt * 1000
          : conversation.updatedAt
        : 0,
      live: false,
      mode: conversation.mode ?? "persistent"
    }));
  const homeConversations = [
    ...[...allSessions]
      .filter((session) => isHomeAgentSession(session))
      .map((session) => ({
        sessionId: session.sessionId,
        name: sessionLabel(session),
        at: Math.max(session.startedAt * 1000, session.livePartial?.updatedAtMs ?? 0),
        live: true,
        mode:
          (homeAgent.conversations ?? []).find((c) => c.sessionId === session.sessionId)?.mode ??
          "persistent"
      })),
    ...offlineHomeConversations
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 12);
  const homePendingApprovals = allSessions.flatMap((session) =>
    session.approvals.map((approval) => ({
      sessionId: session.sessionId,
      sessionName: sessionLabel(session),
      approval: {
        id: approval.id,
        kind: approval.kind,
        summary: approval.summary,
        message: approval.message,
        questions: approval.questions
      }
    }))
  );
  const rowsByWorkspace: Record<string, TaskRow[]> = {};
  for (const { workspace, sessions: workspaceSessions } of byWorkspace) {
    if (workspaceSessions.length > 0) {
      rowsByWorkspace[workspace.id] = orderSessionsWithSubagents(workspaceSessions).map((entry) =>
        toTreeRow(entry, botColors, daemonHost, liveHosts)
      );
    }
  }

  if (!bootReady) {
    return <BootSkeletonScreen />;
  }

  if (mainView.kind === "home" && isNarrow) {
    return (
      <main className="anim-view-enter flex h-full w-full flex-col overflow-hidden bg-canvas" style={rootStyle}>
        <div className="flex min-h-[52px] shrink-0 items-center gap-1 border-b border-line px-2">
          <button
            type="button"
            aria-label="Volver a sesiones"
            onClick={() => withViewTransition(() => setMainView({ kind: "empty" }))}
            className="btn-spring inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
          <span className="text-[15px] font-semibold tracking-[-0.015em] text-ink">Inicio</span>
        </div>
        <HomeView
          wallpaper={resolveWallpaper(wallpaperId)}
          token={token}
          conversations={homeConversations}
          pendingApprovals={homePendingApprovals}
          notifications={homeNotifications}
          onOpenSession={setSelectedId}
          onSetConversationMode={(sessionId, mode) => void setHomeConversationMode(sessionId, mode)}
          onNewWorkspace={() => withViewTransition(() => setPickerOpen(true))}
          onOpenEngram={() => withViewTransition(() => setMainView({ kind: "engram" }))}
          onNotice={(message) => pushToast(message, "error")}
        />
      </main>
    );
  }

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
          <div className="roam-rail-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="roam-rail-actions">
            <button
              type="button"
              className={`roam-line has-lead${mainView.kind === "empty" || mainView.kind === "home" ? " is-selected" : ""}`}
              aria-current={mainView.kind === "empty" || mainView.kind === "home" ? "page" : undefined}
              onClick={() => withViewTransition(() => setMainView(isNarrow ? { kind: "home" } : { kind: "empty" }))}
            >
              <span className="roam-lead" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1z" />
                </svg>
              </span>
              <span className="roam-name">Inicio</span>
            </button>
          </div>
          {error !== "" && (
            <InlineAlert
              role="status"
              tone="error"
              message={error}
              onDismiss={() => setError("")}
              className="mx-2.5 mt-2"
            />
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
            query=""
            onStarted={(sessionId, workspace, displayName) => beginOptimisticSession(sessionId, workspace, displayName)}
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
                        <div className="grid transition-[grid-template-rows,opacity] duration-300" style={{ gridTemplateRows: collapsed ? "0fr" : "1fr", opacity: collapsed ? 0 : 1, transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}>
                          <div className="overflow-hidden">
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
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )
            )}
          </div>
          </div>
          <footer className="roam-foot">
            <QuotaPanel
              antigravity={quota.providers.antigravity}
              opencode={quota.providers.opencode}
              workbuddy={quota.providers.workbuddy}
              refreshing={quotaRefreshing}
              onRefresh={handleRefreshQuota}
            />
            <div className="roam-foot-theme flex items-center gap-1">
              <SettingsMenu wallpaperId={wallpaperId} onSelectWallpaper={selectWallpaper} />
              <ThemeToggle />
            </div>
          </footer>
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
            ) : mainView.kind === "engram" ? (
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-ink">
                  Memoria Engram
                </h2>
                <p className="truncate text-[13px] text-ink-3">
                  Memorias persistentes de los proyectos de esta máquina
                </p>
              </div>
            ) : (
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-ink">Inicio</h2>
                <p className="truncate text-[13px] text-ink-3">Agente libre y notificaciones</p>
              </div>
            )}
            {selected && selectedWorkspace && (
              <button
                type="button"
                onClick={() => setGitWorkspace(selectedWorkspace)}
                aria-label={`Estado de git en ${selectedWorkspace.name}`}
                title="Ver grafo y ramas de git"
                className="btn-spring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-[13px] font-medium text-ink-2 hover:bg-hover hover:text-ink"
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path d="M18 9a9 9 0 0 1-9 9" />
                </svg>
                <span>Ramas</span>
              </button>
            )}
            {selected && selectedWorkspace && (
              <button
                type="button"
                onClick={() => setFilesWorkspace(selectedWorkspace)}
                aria-label={`Archivos de ${selectedWorkspace.name}`}
                title="Ver archivos del proyecto"
                className="btn-spring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-[13px] font-medium text-ink-2 hover:bg-hover hover:text-ink"
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                </svg>
                <span>Archivos</span>
              </button>
            )}
            {selected && (
              <button
                type="button"
                onClick={() => setBrowserOpen((open) => !open)}
                aria-label={browserOpen ? "Ocultar navegador en vivo" : "Abrir navegador en vivo"}
                aria-pressed={browserOpen}
                title={browserOpen ? "Ocultar navegador en vivo" : "Abrir navegador en vivo"}
                className={`btn-spring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control border px-2.5 text-[13px] font-medium ${
                  browserOpen
                    ? "border-accent/50 bg-hover text-ink"
                    : "border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink"
                }`}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <path d="M12 3a14 14 0 0 1 0 18" />
                  <path d="M12 3a14 14 0 0 0 0 18" />
                </svg>
                <span>Navegador</span>
              </button>
            )}
          </header>
          {(() => {
            switch (mainView.kind) {
              case "engram":
                return (
                  <Suspense fallback={null}>
                    <EngramView token={token} embedded />
                  </Suspense>
                );
              case "home":
              case "empty":
                return (
                  <HomeView
                    wallpaper={resolveWallpaper(wallpaperId)}
                    token={token}
                              conversations={homeConversations}
                    pendingApprovals={homePendingApprovals}
                    notifications={homeNotifications}
                    onOpenSession={setSelectedId}
                    onSetConversationMode={(sessionId, mode) => void setHomeConversationMode(sessionId, mode)}
                    onNewWorkspace={() => withViewTransition(() => setPickerOpen(true))}
                    onOpenEngram={() => withViewTransition(() => setMainView({ kind: "engram" }))}
                    onNotice={(message) => pushToast(message, "error")}
                  />
                );
              case "session":
                return selected ? (
                  <div className="flex h-full min-w-0 flex-1 overflow-hidden">
                    <div className="flex h-full min-w-0 flex-1 flex-col">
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
                        browserOpen={browserOpen}
                        onToggleBrowser={() => setBrowserOpen((open) => !open)}
                        onResumeSession={
                          selectedWorkspace
                            ? (target) => resumeFromEmptySession(selected.sessionId, selectedWorkspace, target)
                            : undefined
                        }
                        onClientError={handleClientError}
                      />
                    </div>
                    {browserOpen && (
                      <Suspense fallback={null}>
                        <BrowserPanel token={token} onClose={() => setBrowserOpen(false)} />
                      </Suspense>
                    )}
                  </div>
                ) : (
                  <div className="roam-main-empty">Elige una sesión del panel izquierdo</div>
                );
            }
          })()}
        </div>
      </div>
      {pickerOpen && (
        <WorkspacePicker
          token={token}
          onClose={() => withViewTransition(() => setPickerOpen(false))}
          onCreated={() => setWorkspacesRefresh((current) => current + 1)}
        />
      )}
      {gitWorkspace && (
        <Suspense fallback={null}>
          <WorkspaceGitDrawer
            workspace={gitWorkspace}
            token={token}
            onClose={() => setGitWorkspace(null)}
          />
        </Suspense>
      )}
      {filesWorkspace && (
        <Suspense fallback={null}>
          <WorkspaceFilesDrawer
            workspace={filesWorkspace}
            token={token}
            onClose={() => setFilesWorkspace(null)}
          />
        </Suspense>
      )}
      <ToastViewport />
    </div>
  );
}

function Root() {
  const tokenRef = useRef<string>(readToken());
  const sessionIdRef = useRef<string | null>(null);
  const reporter = useMemo(
    () =>
      createClientErrorReporter({
        getToken: () => tokenRef.current,
        getSessionId: () => sessionIdRef.current,
        appVersion: APP_VERSION
      }),
    []
  );

  const handleTokenChange = useCallback((next: string) => {
    tokenRef.current = next;
  }, []);

  const handleSessionIdChange = useCallback((next: string | null) => {
    sessionIdRef.current = next;
  }, []);

  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      const detail = event.error ? extractErrorDetails(event.error) : { message: event.message || "Script error" };
      void reporter.report({
        kind: "js_error",
        message: detail.message,
        ...(detail.stack ? { stack: detail.stack } : {}),
        context: {
          ...(event.filename ? { filename: event.filename } : {}),
          ...(event.lineno ? { lineno: event.lineno } : {}),
          ...(event.colno ? { colno: event.colno } : {})
        }
      });
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const detail = extractErrorDetails(event.reason);
      void reporter.report({
        kind: "unhandled_rejection",
        message: detail.message,
        ...(detail.stack ? { stack: detail.stack } : {})
      });
    };
    const onOnline = () => {
      void reporter.flushPending();
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      window.removeEventListener("online", onOnline);
    };
  }, [reporter]);

  const bridge = useMemo<ClientErrorBridge>(
    () => ({
      reporter,
      onTokenChange: handleTokenChange,
      onSessionIdChange: handleSessionIdChange
    }),
    [reporter, handleTokenChange, handleSessionIdChange]
  );

  return (
    <ErrorBoundary
      onError={(error, componentStack) => {
        const detail = extractErrorDetails(error);
        return reporter.report({
          kind: "react_boundary",
          message: detail.message,
          ...(detail.stack ? { stack: detail.stack } : {}),
          componentStack
        });
      }}
    >
      <ClientErrorContext.Provider value={bridge}>
        <App />
      </ClientErrorContext.Provider>
    </ErrorBoundary>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
