import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { authHeaders } from "./lib/auth-headers";
import { sendButtonStyle } from "./lib/send-button";
import { useKeyboardHeight } from "./lib/use-keyboard-height";
import { useScrollLock } from "./lib/use-scroll-lock";
import { renderMarkdown } from "./lib/markdown";
import { pruneEchoes, type LocalEcho } from "./lib/echo";
import StreamingText, { MessageActions, textToTokens } from "./lib/streaming-text";
import WorkIndicator, { resolveWorkIndicatorLabel } from "./lib/work-indicator";
import ThemeToggle from "./components/ThemeToggle";
import BotIcon from "./components/BotIcon";
import ToolChips, { type ToolStep } from "./components/ToolChips";
import SubagentResultCard, { parseSubagentResultNote } from "./components/SubagentResultCard";
import { buildToolCodeBlock } from "./lib/code-diff";
import TodoTasks, { parseTodoStatus, type TodoTask } from "./components/TodoTasks";
import ApprovalCard, { type ApprovalQuestion } from "./components/primitives/ApprovalCard";

/**
 * Per-session view cache: switching sessions remounts ChatView
 * (key={sessionId}), which used to wipe entries/scroll/draft and refetch
 * the whole thread from zero behind a skeleton. The last rendered view
 * of each session is restored instantly on return; the poll then fetches
 * only the tail since the cached cursor, asynchronously.
 */
interface SessionViewCache {
  entries: ChatEntry[];
  todos: TodoTask[];
  echoes: LocalEcho[];
  partialEntry: ChatEntry | null;
  cursor: string | undefined;
  draft: string;
  scrollTop: number;
  pinned: boolean;
}

const sessionViewCache = new Map<string, SessionViewCache>();
// Bounds are deliberately small: a single PC thread can be ~1MB of JSON
// (images base64), and retaining 20 of them keeps tens of MB of parsed
// objects alive in the PWA, enough to OOM WebKit on iOS.
const SESSION_VIEW_CACHE_LIMIT = 6;
const SESSION_VIEW_CACHE_MAX_ENTRIES = 250;

function readSessionView(sessionId: string): SessionViewCache | undefined {
  const hit = sessionViewCache.get(sessionId);
  if (hit) {
    // Refresh recency so the limit evicts the least recently viewed session.
    sessionViewCache.delete(sessionId);
    sessionViewCache.set(sessionId, hit);
  }
  return hit;
}

function writeSessionView(sessionId: string, view: SessionViewCache): void {
  if (view.entries.length > SESSION_VIEW_CACHE_MAX_ENTRIES) {
    sessionViewCache.delete(sessionId);
    return;
  }
  sessionViewCache.delete(sessionId);
  sessionViewCache.set(sessionId, view);
  while (sessionViewCache.size > SESSION_VIEW_CACHE_LIMIT) {
    const oldest = sessionViewCache.keys().next().value;
    if (oldest === undefined) break;
    sessionViewCache.delete(oldest);
  }
}
import ApprovalConfirm, { canRespondToConfirm, type ApprovalConfirmState } from "./components/primitives/ApprovalConfirm";
import GlideMenu from "./components/primitives/GlideMenu";
import InlineAlert from "./components/primitives/InlineAlert";
import ThinkingState, { type ThinkingRow } from "./components/primitives/ThinkingState";
import { pushToast } from "./lib/toast";
import { withViewTransition } from "./lib/view-transition";
import { parsePromptToken, replacePromptToken } from "./lib/prompt-token";
import { isPinnedToBottom } from "./lib/pinned-scroll";
import { groupAssistantEntries } from "./lib/thread-grouping";
import {
  appendTranscript,
  finalTranscript,
  pickSpeechRecognition,
  type DictationRecognition
} from "./lib/dictation";
import { isImageMimeAllowed, MAX_IMAGE_BASE64_CHARS, planImageResize } from "./lib/attachment";
import {
  getPollIntervalMs,
  isSessionActive,
  partitionThreadEntries,
  shouldReduceMotion
} from "./lib/streaming";
import {
  formatWorkspaceSessionDate,
  isSessionAlreadyOpen,
  normalizeWorkspaceSessions,
  readCallFailure,
  type WorkspaceSession
} from "./lib/workspaces";

/**
 * Session text rendered as readable markdown. The raw text is escaped
 * inside renderMarkdown, so this is safe for untrusted threads.
 * Classes keep everything inside the phone width: long tokens wrap,
 * only fenced code scrolls internally, never the page.
 */
function MarkdownText({ text, small }: { text: string; small?: boolean }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return (
    <div
      className={
        (small ? "text-[14px] leading-[1.45] " : "text-[17px] leading-[1.6] ") +
        "min-w-0 max-w-full [overflow-wrap:anywhere] " +
        "[&_p]:my-1 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 " +
        "[&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 " +
        "[&_a]:text-accent [&_a]:underline " +
        "[&_pre]:my-1 [&_pre]:max-w-full [&_pre]:overflow-x-hidden [&_pre]:whitespace-pre-wrap [&_pre]:[overflow-wrap:anywhere] sm:[&_pre]:overflow-x-auto sm:[&_pre]:whitespace-pre [&_pre]:rounded-[6px] [&_pre]:bg-field [&_pre]:p-2 [&_pre]:text-[12.5px] " +
        "[&_code]:[overflow-wrap:anywhere] [&_code]:[word-break:break-word] [&_li]:min-w-0 [&_li]:[overflow-wrap:anywhere] " +
        "[&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-2"
      }
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export interface ChatEntry {
  id: string;
  timestamp?: string;
  role: "user" | "assistant" | "note" | "command";
  text: string;
  thinking?: string;
  partial?: boolean;
  images?: Array<{ mediaType: string; data: string }>;
  command?: { label?: string; status?: string; exitCode?: number; outputPath?: string; command?: string };
  tools?: Array<{ id: string; name: string; arguments: Record<string, unknown>; output?: string; isError?: boolean; images?: Array<{ mediaType: string; data: string }> }>;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number };
  model?: string;
}

const EFFORT_LEVELS: Array<{ value: string; label: string }> = [
  { value: "off", label: "Apagado" },
  { value: "minimal", label: "Mínimo" },
  { value: "low", label: "Bajo" },
  { value: "medium", label: "Medio" },
  { value: "high", label: "Alto" },
  { value: "xhigh", label: "Muy alto" },
  { value: "max", label: "Máximo" }
];

function formatTokenCount(count: number): string {
  if (count < 1000) return `${Math.round(count)}`;
  if (count >= 1_000_000) {
    const millions = count / 1_000_000;
    return `${millions >= 10 ? Math.round(millions) : millions.toFixed(1).replace(/\.0$/, "")}M`;
  }
  const thousands = count / 1000;
  return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, "")}k`;
}

async function fetchThread(
  token: string,
  sessionId: string,
  since?: string
): Promise<{ entries: ChatEntry[]; todos: TodoTask[]; thinkingLevel?: string }> {
  const params = new URLSearchParams({ sessionId });
  if (since) params.set("since", since);
  const response = await fetch(`./thread?${params.toString()}`, {
    headers: authHeaders(token)
  });
  if (!response.ok) throw new Error(`http ${response.status}`);
  const body = (await response.json()) as {
    entries?: ChatEntry[];
    todos?: Array<{ id: number; title: string; status: string; note?: string }>;
    thinkingLevel?: string;
  };
  const todos: TodoTask[] = (body.todos ?? []).map((todo) => ({
    ...todo,
    status: parseTodoStatus(todo.status)
  }));
  const thinkingLevel =
    typeof body.thinkingLevel === "string" && body.thinkingLevel.trim().length > 0
      ? body.thinkingLevel.trim()
      : undefined;
  return { entries: body.entries ?? [], todos, ...(thinkingLevel ? { thinkingLevel } : {}) };
}

/** Lo que la cabecera dice además del nombre: solo estados, no trabajo. */
export function headerState(activity: string, source?: string, reachable?: boolean): string {
  if (source === "transcript" || reachable === false) return "solo lectura";
  if (activity === "starting") return "conectando con pi…";
  if (source === "attached") return "alcanzable (silenciosa)";
  if (activity === "unknown") return "";
  if (activity === "blocked") return "espera tu respuesta";
  if (activity === "error") return "algo falló en la sesión";
  return "";
}

/**
 * La etiqueta del indicador de trabajo, que va en el hilo y no en la cabecera:
 * lo que el usuario pidió ver después de su mensaje.
 */
function workLabel(activity: string): string {
  if (activity === "unknown") return "";
  if (activity === "starting") return "arrancando la sesión";
  if (activity === "thinking") return "pensando";
  if (activity === "tooling" || activity === "editing") return "trabajando";
  return "";
}

function thinkingToRows(thinking: string): ThinkingRow[] {
  const paragraphs = thinking
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0 && thinking.trim()) {
    return [{ primary: thinking.trim() }];
  }
  return paragraphs.map((p) => ({ primary: p }));
}

function baseName(path: string): string {
  const clean = path.replace(/\/+$/, "");
  return clean.split("/").pop() || clean;
}

function toolToStep(tool: { id: string; name: string; arguments: Record<string, unknown>; output?: string; isError?: boolean; images?: Array<{ mediaType: string; data: string }> }): ToolStep {
  const args = tool.arguments ?? {};
  const command = typeof args.command === "string" ? args.command : undefined;
  const filePath =
    typeof args.path === "string"
      ? args.path
      : typeof args.file_path === "string"
      ? args.file_path
      : typeof args.filePath === "string"
      ? args.filePath
      : "";
  const normalizedToolName = tool.name.replace(/^mcp_pi_/, "");
  let icon = "run";
  let label = tool.name;
  let chip = tool.name;
  let mono = true;
  let detailMono = true;

  if (tool.name === "bash" || command) {
    icon = "run";
    label = "Ejecutar";
    chip = (command ?? tool.name).split("\n")[0].slice(0, 90);
  } else if (normalizedToolName === "edit" || normalizedToolName === "write") {
    icon = "write";
    label = normalizedToolName === "write" ? "Escribir" : "Editar";
    chip = baseName(filePath) || tool.name;
  } else if (tool.name === "read") {
    icon = "read";
    label = "Leer";
    chip = baseName(filePath) || "archivo";
    detailMono = false;
  } else if (tool.name === "fetch_content") {
    icon = "read";
    label = "Leer web";
    chip = typeof args.url === "string" ? args.url.replace(/^https?:\/\//, "").slice(0, 90) : "url";
    detailMono = false;
  } else if (tool.name === "web_search") {
    icon = "read";
    label = "Buscar web";
    const queries = Array.isArray(args.queries) ? args.queries.filter((q): q is string => typeof q === "string") : [];
    chip = (queries[0] ?? "búsqueda").slice(0, 90);
    detailMono = false;
  } else if (tool.name.startsWith("ask_user")) {
    icon = "think";
    label = "Preguntar";
    chip = typeof args.question === "string" ? args.question.slice(0, 90) : tool.name;
    detailMono = false;
  } else {
    const firstValue = Object.values(args).find((value) => typeof value === "string");
    chip = typeof firstValue === "string" ? firstValue.slice(0, 90) : tool.name;
  }

  const output = tool.output ?? "";
  const detail: ToolStep["detail"] = output
    ? output
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => ({
          text: line,
          ...(line.startsWith("+") ? { tone: "add" as const } : line.startsWith("-") ? { tone: "del" as const } : {})
        }))
    : tool.isError
    ? [{ text: "la herramienta falló" }]
    : [];
  const codeBlock = buildToolCodeBlock(tool.name, args);
  return {
    icon,
    label,
    chip,
    mono,
    detailMono,
    detail,
    ...(tool.images && tool.images.length > 0 ? { images: tool.images } : {}),
    ...(codeBlock ? { codeBlock } : {}),
  };
}

/**
 * One session as a conversation: user on the right, the assistant on the
 * left, thinking collapsed under its own message, daemon notes centered.
 * Polls ./thread?since= every 2s (L3); headerNote reflects states like
 * waiting for user response or errors, never typing (the work indicator
 * lives in the thread).
 */
export default function ChatView({
  sessionId,
  name,
  activity,
  approvals,
  livePartial,
  token,
  onBack,
  embedded = false,
  provider,
  model,
  models,
  commands,
  peerSessions,
  source,
  reachable,
  isSubagent = false,
  hostBadge,
  thinkingLevel,
  workspaceId,
  openSessionIds = [],
  onOpenGit,
  onOpenFiles,
  browserOpen = false,
  onToggleBrowser,
  onResumeSession,
  onClientError
}: {
  sessionId: string;
  name: string;
  activity: string;
  approvals: Array<{ id?: string; kind?: string; summary: string; message?: string; questions?: ApprovalQuestion[] }>;
  livePartial?: { text: string; updatedAtMs: number };
  token: string;
  onBack: () => void;
  embedded?: boolean;
  provider?: string;
  model?: string;
  models?: Array<{ provider: string; id: string; name?: string; contextWindow?: number }>;
  commands?: Array<{ name: string; description?: string; source: string }>;
  peerSessions?: Array<{ sessionId: string; name: string }>;
  source?: "published" | "attached" | "transcript";
  reachable?: boolean;
  isSubagent?: boolean;
  hostBadge?: string;
  thinkingLevel?: string;
  workspaceId?: string;
  openSessionIds?: readonly string[];
  onOpenGit?: () => void;
  onOpenFiles?: () => void;
  browserOpen?: boolean;
  onToggleBrowser?: () => void;
  onResumeSession?: (target: WorkspaceSession) => Promise<string | null>;
  onClientError?: (input: {
    kind: "network";
    message: string;
    sessionId: string;
    context?: Record<string, string | number | boolean | null>;
  }) => void;
}) {
  const restoredView = useRef(readSessionView(sessionId)).current;
  const [entries, setEntries] = useState<ChatEntry[]>(() => restoredView?.entries ?? []);
  const [initialLoading, setInitialLoading] = useState(() => restoredView === undefined);
  const [todos, setTodos] = useState<TodoTask[]>(() => restoredView?.todos ?? []);
  const [echoes, setEchoes] = useState<LocalEcho[]>(() => restoredView?.echoes ?? []);
  const [partialEntry, setPartialEntry] = useState<ChatEntry | null>(() => restoredView?.partialEntry ?? null);
  const [isDocVisible, setIsDocVisible] = useState(() =>
    typeof document !== "undefined" ? document.visibilityState !== "hidden" : true
  );
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(() => restoredView?.draft ?? "");
  const [pendingImage, setPendingImage] = useState<{ preview: string; mediaType: string; data: string } | null>(null);
  const [sendState, setSendState] = useState<
    | { kind: "idle" }
    | { kind: "sending" }
    | { kind: "closed" }
    | { kind: "failed"; status: string }
  >({ kind: "idle" });
  const [stopState, setStopState] = useState<"idle" | "stopping" | "stopped" | "failed">("idle");
  type ComposerMenu =
    | { kind: "closed" }
    | { kind: "dismissed" }
    | { kind: "plus" }
    | { kind: "commands" };
  const [composerMenu, setComposerMenu] = useState<ComposerMenu>({ kind: "closed" });
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  const [activeMenuIndex, setActiveMenuIndex] = useState(0);
  const [menuRowBox, setMenuRowBox] = useState<{ top: number; height: number } | null>(null);
  const menuRowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [sweepKey, setSweepKey] = useState(0);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeSessions, setResumeSessions] = useState<WorkspaceSession[]>([]);
  const [resumeLoading, setResumeLoading] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const [resumingId, setResumingId] = useState<string | null>(null);
  const [filesPath, setFilesPath] = useState("");
  const [fileEntries, setFileEntries] = useState<Array<{ name: string; path: string; type: "dir" | "file" }>>([]);
  const [filesError, setFilesError] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelState, setModelState] = useState<"idle" | "switching" | "switched" | "failed">("idle");
  const [contextOpen, setContextOpen] = useState(false);
  const [effortOverride, setEffortOverride] = useState<string | null>(null);
  const [threadThinkingLevel, setThreadThinkingLevel] = useState<string | null>(null);

  useEffect(() => {
    if (thinkingLevel) setEffortOverride(null);
  }, [thinkingLevel]);

  useEffect(() => {
    if (stopState === "failed") {
      pushToast("no se pudo detener (esa sesión no tiene canal de control abierto)", "error");
    }
  }, [stopState]);

  useEffect(() => {
    if (modelState === "switched") {
      pushToast("modelo cambiado en esta sesión", "success");
    } else if (modelState === "failed") {
      pushToast("no se pudo cambiar el modelo (esa sesión no tiene canal de control abierto)", "error");
    }
  }, [modelState]);

  useEffect(() => {
    if (!commandNotice) return;
    const isErr = /no se pudo|no llegó|sin conexión|demasiado grande|no es una imagen/i.test(commandNotice);
    pushToast(commandNotice, isErr ? "error" : "info");
    setCommandNotice(null);
  }, [commandNotice]);

  useEffect(() => {
    if (sendState.kind === "closed") {
      pushToast("Esa sesión ya no está abierta", "error");
    } else if (sendState.kind === "failed") {
      pushToast(`No se pudo enviar (${sendState.status})`, "error");
    }
  }, [sendState]);
  const [dictating, setDictating] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ mediaType: string; data: string } | null>(null);
  const [confirmState, setConfirmState] = useState<ApprovalConfirmState>({ kind: "idle" });
  const recognitionRef = useRef<DictationRecognition | null>(null);
  // El botón de dictar solo existe si el navegador reconoce voz (T2): sin
  // SpeechRecognition el control no se monta en vez de quedar muerto.
  const dictationCtor = useMemo(
    () => (typeof window === "undefined" ? null : pickSpeechRecognition(window)),
    []
  );
  const cursor = useRef<string | undefined>(restoredView?.cursor);
  const msgsRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const queuedSendsRef = useRef<string[]>([]);
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const composerAnchorRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLButtonElement>(null);
  const contextRef = useRef<HTMLButtonElement>(null);
  const selectedModelRef = useRef<HTMLButtonElement>(null);
  const [modelMenuPos, setModelMenuPos] = useState<{ left: number; bottom: number; maxHeight: number }>({ left: 8, bottom: 0, maxHeight: 320 });
  const [contextMenuPos, setContextMenuPos] = useState<{ left: number; bottom: number; maxHeight: number }>({ left: 8, bottom: 0, maxHeight: 360 });
  const pinnedRef = useRef(true);
  const showDebug = new URLSearchParams(location.search).get("debug") === "1";
  const [debugInfo, setDebugInfo] = useState("");
  const { keyboardHeight, isKeyboardVisible, triggerPreLift } = useKeyboardHeight();
  useScrollLock(isKeyboardVisible);

  const confirmApproval = approvals.find((approval) => approval.kind === "confirm");
  const primaryApproval = confirmApproval ?? approvals[0];

  useEffect(() => {
    setConfirmState({ kind: "idle" });
  }, [primaryApproval?.id]);

  const answerConfirm = async (granted: boolean) => {
    if (!canRespondToConfirm(confirmState)) return;
    setConfirmState({ kind: "sending" });
    try {
      const response = await fetch("./answer", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId, text: granted ? "Yes" : "No" })
      });
      if (!response.ok) throw new Error(`answer ${response.status}`);
      setConfirmState({ kind: "resolved", decision: granted ? "granted" : "denied" });
    } catch {
      setCommandNotice("no se pudo responder el permiso (esa sesión no tiene canal de control abierto)");
      setConfirmState({ kind: "idle" });
    }
  };

  const pollInterval = getPollIntervalMs({
    visible: isDocVisible,
    active: isSessionActive(activity),
    hasPartial: Boolean(partialEntry)
  });

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (initial: boolean) => {
      if (!mountedRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        const fresh = await fetchThread(token, sessionId, initial ? undefined : cursor.current);
        if (!mountedRef.current) return;
        const applyFresh = () => {
        if (!mountedRef.current) return;
        setTodos(fresh.todos);
        if (fresh.thinkingLevel) setThreadThinkingLevel(fresh.thinkingLevel);
        const { partial, committed, nextCursor } = partitionThreadEntries(fresh.entries);
        if (nextCursor) {
          cursor.current = nextCursor;
        }
        if (committed.length > 0) {
          setEntries((previous) => {
            const known = new Set(previous.map((entry) => entry.id));
            const newItems = committed.filter((entry) => !known.has(entry.id));
            return newItems.length > 0 ? [...previous, ...newItems] : previous;
          });
          const serverUserTexts = new Set(
            committed.filter((entry) => entry.role === "user").map((entry) => entry.text)
          );
          setEchoes((previous) => pruneEchoes(serverUserTexts, previous));
        }
        setPartialEntry(partial);
        setError("");
        if (initial) setInitialLoading(false);
        };
        if (initial) withViewTransition(applyFresh); else applyFresh();
      } catch (err) {
        if (mountedRef.current && activityRef.current !== "starting") {
          setError("sin conexión — reintentando…");
          onClientError?.({
            kind: "network",
            message: err instanceof Error && err.message ? err.message : "thread fetch failed",
            sessionId,
            context: { endpoint: "/thread", initial }
          });
        }
      } finally {
        if (initial && mountedRef.current) setInitialLoading(false);
      }
    },
    [token, sessionId, onClientError]
  );

  useEffect(() => {
    queuedSendsRef.current = [];
    setThreadThinkingLevel(null);
    setContextOpen(false);
    setResumeOpen(false);
    setResumeSessions([]);
    setResumeError("");
    setResumingId(null);
    return () => {
      queuedSendsRef.current = [];
    };
  }, [sessionId]);

  const loadPreviousSessions = useCallback(async () => {
    if (!workspaceId) return;
    setResumeOpen(true);
    setResumeLoading(true);
    setResumeError("");
    try {
      const response = await fetch(`./workspaces/${encodeURIComponent(workspaceId)}/sessions`, {
        headers: authHeaders(token),
        cache: "no-store"
      });
      if (!response.ok) {
        setResumeError(await readCallFailure(response, "no se pudieron cargar las sesiones previas"));
        return;
      }
      const body = (await response.json()) as { sessions?: unknown };
      setResumeSessions(normalizeWorkspaceSessions(body?.sessions));
    } catch {
      setResumeError("sin conexión — no se pudieron cargar las sesiones previas");
    } finally {
      setResumeLoading(false);
    }
  }, [token, workspaceId]);

  const handleResumePrevious = async (target: WorkspaceSession) => {
    if (!onResumeSession || resumingId !== null) return;
    if (isSessionAlreadyOpen(target.sessionId, openSessionIds)) return;
    setResumingId(target.sessionId);
    setResumeError("");
    const failure = await onResumeSession(target);
    if (!mountedRef.current) return;
    if (failure) {
      setResumeError(failure);
      setResumingId(null);
    }
  };

  useEffect(() => {
    const cached = readSessionView(sessionId);
    if (cached) {
      // Returning to an already-seen session: restore instantly and fetch
      // only the tail since the cached cursor, in the background. No
      // skeleton, no full reload — pending approvals stay answerable.
      setEntries(cached.entries);
      setTodos(cached.todos);
      setEchoes(cached.echoes);
      setPartialEntry(cached.partialEntry);
      setDraft(cached.draft);
      setInitialLoading(false);
      setError("");
      cursor.current = cached.cursor;
      void load(false);
      return;
    }
    setEntries([]);
    setInitialLoading(true);
    setTodos([]);
    setEchoes([]);
    setPartialEntry(null);
    setDraft("");
    setError("");
    cursor.current = undefined;
    void load(true);
  }, [sessionId, token, load]);

  // Persist this session's rendered view so switching away and back is
  // instant (see SessionViewCache). Scroll position is patched into the
  // cached entry by the scroll listener below and preserved across writes.
  useEffect(() => {
    writeSessionView(sessionId, {
      entries,
      todos,
      echoes,
      partialEntry,
      cursor: cursor.current,
      draft,
      scrollTop: sessionViewCache.get(sessionId)?.scrollTop ?? 0,
      pinned: pinnedRef.current
    });
  }, [sessionId, entries, todos, echoes, partialEntry, draft]);

  useEffect(() => {
    const el = msgsRef.current;
    if (!el) return;
    const onScroll = () => {
      pinnedRef.current = isPinnedToBottom(el);
      const cached = sessionViewCache.get(sessionId);
      if (cached) {
        cached.scrollTop = el.scrollTop;
        cached.pinned = pinnedRef.current;
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [sessionId]);

  useEffect(() => {
    if (reachable === false) return;
    const frame = requestAnimationFrame(() => {
      draftRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [sessionId, reachable]);

  useEffect(() => {
    const onVisibilityChange = () => {
      const visible = document.visibilityState !== "hidden";
      setIsDocVisible(visible);
      if (visible) {
        void load(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => {
      void load(false);
    }, pollInterval);
    return () => clearInterval(timer);
  }, [load, pollInterval]);

  // Initial entry into a conversation: jump to bottom instantly.
  // Smooth scroll is reserved for subsequent confirmed entries or echoes while already inside.
  const initialScrollDone = useRef(false);
  useEffect(() => {
    initialScrollDone.current = false;
  }, [sessionId]);

  // Smooth scroll only when confirmed entries or local echoes arrive
  useEffect(() => {
    const el = msgsRef.current;
    if (!el) return;

    if (!initialScrollDone.current) {
      if (entries.length > 0) {
        const cached = readSessionView(sessionId);
        if (cached && cached.scrollTop > 0) {
          el.scrollTop = cached.scrollTop;
          pinnedRef.current = cached.pinned;
        } else {
          el.scrollTop = el.scrollHeight;
          pinnedRef.current = true;
        }
        initialScrollDone.current = true;
        requestAnimationFrame(() => {
          if (el && pinnedRef.current) {
            el.scrollTop = el.scrollHeight;
          }
        });
      }
      return;
    }

    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [entries.length, echoes.length]);

  // Instant scroll on live partial updates to follow streaming caret without animation jank
  useEffect(() => {
    if (partialEntry?.text) {
      msgsRef.current?.scrollTo({ top: msgsRef.current.scrollHeight, behavior: "auto" });
    }
  }, [partialEntry?.text]);

  // Track whether the scroll position is pinned to bottom, maintained via
  // a passive scroll listener so the animation frame loop knows when to pin.
  useEffect(() => {
    const el = msgsRef.current;
    if (!el) return;

    const onScroll = () => {
      pinnedRef.current = isPinnedToBottom(el);
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    pinnedRef.current = isPinnedToBottom(el);

    return () => {
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  // Expanding a Pensamiento, or opening/closing the mobile Tareas drawer,
  // changes either the content height or the scroll port's own clientHeight:
  // keep the view pinned while at the bottom, and clamp + nudge scrollTop
  // when the port grows taller so iOS Safari repaints instead of leaving a
  // blank gap below the last message.
  useEffect(() => {
    const el = msgsRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    let prevClientHeight = el.clientHeight;
    let frameId: number | null = null;
    const observer = new ResizeObserver(() => {
      const nextClientHeight = el.clientHeight;
      const grew = nextClientHeight > prevClientHeight;
      prevClientHeight = nextClientHeight;
      const maxScrollTop = Math.max(0, el.scrollHeight - nextClientHeight);
      if (pinnedRef.current || el.scrollTop > maxScrollTop) {
        if (grew && maxScrollTop > 0) {
          el.scrollTop = Math.max(0, maxScrollTop - 1);
          if (frameId !== null) cancelAnimationFrame(frameId);
          frameId = requestAnimationFrame(() => {
            frameId = null;
            el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
          });
        } else {
          el.scrollTop = maxScrollTop;
        }
      }
    });
    observer.observe(content);
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, []);

  // The padded end must be consumed by scrolling the port itself: scrolling
  // a spacer that precedes the padding leaves it below the fold forever.
  // When the keyboard closes (keyboardHeight returns to 0), clamp and nudge
  // scrollTop so iOS Safari repaints instead of leaving a keyboard-tall blank gap.
  useEffect(() => {
    const el = msgsRef.current;
    if (!el) return;
    if (isKeyboardVisible && msgsRef.current) {
      msgsRef.current.scrollTop = msgsRef.current.scrollHeight;
      return;
    }
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (pinnedRef.current || el.scrollTop > maxScrollTop) {
      el.scrollTop = Math.max(0, maxScrollTop - 1);
      const frameId = requestAnimationFrame(() => {
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      });
      return () => cancelAnimationFrame(frameId);
    }
  }, [isKeyboardVisible, keyboardHeight]);

  // The composer grows with the text up to a cap instead of scrolling one
  // row: reset, measure, clamp. Past the cap it scrolls inside (max-h-28).
  useLayoutEffect(() => {
    const el = draftRef.current;
    if (!el) return;
    if (draft.length === 0) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  }, [draft]);

  // ?debug=1 paints the real numbers on screen: visual vs layout viewport,
  // rendered root height and focus. Safari disagreements show up here.
  useEffect(() => {
    if (!showDebug) return;
    const viewport = window.visualViewport;
    const update = () =>
      setDebugInfo(
        `vv:${Math.round(viewport?.height ?? -1)} off:${Math.round(viewport?.offsetTop ?? -1)} ` +
          `inner:${window.innerHeight} root:${rootRef.current?.clientHeight ?? -1} ` +
          `focus:${document.activeElement?.tagName ?? "?"}`
      );
    update();
    const timer = setInterval(update, 500);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      clearInterval(timer);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, [showDebug]);

  useEffect(() => {
    if (activity === "starting") return;
    if (queuedSendsRef.current.length === 0) return;
    const queued = queuedSendsRef.current;
    queuedSendsRef.current = [];
    void (async () => {
      if (!mountedRef.current) return;
      setSendState({ kind: "sending" });
      try {
        for (const text of queued) {
          const response = await fetch("./send", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeaders(token) },
            body: JSON.stringify({ sessionId, message: text })
          });
          if (!response.ok) {
            if (!mountedRef.current) return;
            if (response.status === 404) {
              setSendState({ kind: "closed" });
            } else {
              setSendState({ kind: "failed", status: `http ${response.status}` });
            }
            return;
          }
        }
        if (mountedRef.current) setSendState({ kind: "idle" });
      } catch {
        if (mountedRef.current) setSendState({ kind: "failed", status: "sin conexión" });
      }
    })();
  }, [activity, sessionId, token]);

  const isReachable = reachable !== false;
  const isStarting = activity === "starting";
  const disabledReason =
    source === "transcript"
      ? "Sesión de solo lectura — no se puede enviar"
      : "Sesión no alcanzable — no hay socket de presencia para enviar";

  const effectivePartial: ChatEntry | null = (() => {
    const sseText = livePartial?.text?.trim() ? livePartial.text : "";
    const pollText = partialEntry?.text?.trim() ? partialEntry.text : "";
    if (!sseText && !pollText) return partialEntry;
    if (sseText.length >= pollText.length && sseText) {
      return {
        id: `live-${sessionId}`,
        role: "assistant",
        text: sseText,
        partial: true
      };
    }
    return partialEntry;
  })();

  const headerNote = headerState(activity, source, reachable);
  const working = workLabel(activity);
  const hasActiveTodo = todos.some((task) => task.status === "in_progress");
  const workIndicatorLabel = resolveWorkIndicatorLabel({
    activity,
    hasPartialText: Boolean(effectivePartial?.text),
    hasActiveTodo,
    hasPendingApproval: Boolean(primaryApproval),
    isReachable: isReachable && source !== "transcript"
  });
  const isWorking = workIndicatorLabel !== "";
  // Se puede detener mientras la sesión reporta trabajo o tiene una tarea en
  // curso, aunque ya esté saliendo texto: así coincide con el indicador vivo.
  const canStop = (working !== "" || hasActiveTodo) && isReachable && !isStarting;

  // Reafirma el fondo por frame mientras la respuesta llega o el turno trabaja,
  // solo si el usuario está al fondo.
  const hasPartial = Boolean(effectivePartial);
  const isActivelyStreaming = (working !== "" && !isStarting) || hasPartial;
  useEffect(() => {
    if (!isActivelyStreaming) return;
    const el = msgsRef.current;
    let frameId: number;
    const loop = () => {
      if (el && pinnedRef.current) {
        el.scrollTop = el.scrollHeight;
      }
      frameId = requestAnimationFrame(loop);
    };
    frameId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [isActivelyStreaming]);

  const stopDictation = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    setDictating(false);
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // El reconocimiento ya había terminado.
      }
    }
  }, []);

  // Un solo disparo por pulsación: el resultado final cae en el borrador y
  // el reconocimiento se cierra solo (continuous=false). Nada provisorio
  // pinta en el textarea; lo que se anexa es lo que el usuario dictó.
  const toggleDictation = () => {
    if (dictating) {
      stopDictation();
      return;
    }
    if (!dictationCtor || !isReachable) return;
    const recognition = new dictationCtor();
    recognition.lang = document.documentElement.lang || "es";
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const text = finalTranscript(event.results);
      if (text) setDraft((previous) => appendTranscript(previous, text));
    };
    const cleanup = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      setDictating(false);
    };
    recognition.onerror = cleanup;
    recognition.onend = cleanup;
    try {
      recognition.start();
      recognitionRef.current = recognition;
      setDictating(true);
    } catch {
      cleanup();
    }
  };

  useEffect(() => {
    return () => {
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        try {
          recognition.stop();
        } catch {
          // El reconocimiento ya había terminado.
        }
      }
    };
  }, []);

  const promptToken = useMemo(
    () => (composerMenu.kind === "dismissed" ? null : parsePromptToken(draft)),
    [draft, composerMenu.kind]
  );
  const activeMenu: "at" | "slash" | null = (() => {
    switch (composerMenu.kind) {
      case "plus":
        return "at";
      case "commands":
        return "slash";
      case "closed":
      case "dismissed":
        return promptToken?.kind ?? null;
    }
  })();
  const menuQuery = (() => {
    switch (composerMenu.kind) {
      case "plus":
      case "commands":
        return "";
      case "closed":
      case "dismissed":
        return promptToken?.query ?? "";
    }
  })();

  // Fuentes @ (T4): al abrir el panel (por botón o escribiendo `@`) se listan
  // los archivos del proyecto de ESTA sesión (GET /files acotado a su cwd en
  // el daemon); navegar una carpeta vuelve a pedir. Nada se cachea entre aperturas.
  useEffect(() => {
    if (activeMenu !== "at") return;
    let cancelled = false;
    fetch(`./files?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(filesPath)}`, {
      headers: authHeaders(token)
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`files ${response.status}`);
        return (await response.json()) as { entries?: Array<{ name: string; path: string; type: "dir" | "file" }> };
      })
      .then((body) => {
        if (cancelled) return;
        setFileEntries(body.entries ?? []);
        setFilesError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setFileEntries([]);
        setFilesError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [activeMenu, filesPath, sessionId, token]);

  const send = async () => {
    if (!isReachable) return;
    const text = draft.trim();
    const image = pendingImage;
    if (!text && !image) return;
    stopDictation();
    if (image) {
      setDraft("");
      setPendingImage(null);
      setSendState({ kind: "sending" });
      try {
        const response = await fetch("./image", {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders(token) },
          body: JSON.stringify({
            sessionId,
            mediaType: image.mediaType,
            data: image.data,
            ...(text ? { text } : {})
          })
        });
        if (response.ok) {
          setSendState({ kind: "idle" });
        } else if (response.status === 404) {
          setSendState({ kind: "closed" });
        } else {
          setSendState({ kind: "failed", status: `http ${response.status}` });
        }
      } catch {
        setSendState({ kind: "failed", status: "sin conexión" });
      }
      return;
    }
    setEchoes((previous) => [...previous, { id: `local-${Date.now()}`, text, createdAt: Date.now() }]);
    setDraft("");
    if (isStarting) {
      queuedSendsRef.current = [...queuedSendsRef.current, text];
      return;
    }
    setSendState({ kind: "sending" });
    try {
      const response = await fetch("./send", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId, message: text })
      });
      if (response.ok) {
        setSendState({ kind: "idle" });
      } else if (response.status === 404) {
        setSendState({ kind: "closed" });
      } else {
        setSendState({ kind: "failed", status: `http ${response.status}` });
      }
    } catch {
      setSendState({ kind: "failed", status: "sin conexión" });
    }
  };

  /**
   * Detener manda el comando por el canal de control de la sesión, no por el
   * de mensajes: por el socket de notification no entra nada que no sea un
   * mensaje. Se ofrece solo mientras la sesión reporta trabajo y es alcanzable,
   * y el resultado se dice en pantalla — «detenido» o por qué no.
   */
  const stopSession = async () => {
    if (!isReachable || stopState === "stopping") return;
    setStopState("stopping");
    try {
      const response = await fetch("./abort", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId })
      });
      setStopState(response.ok ? "stopped" : "failed");
    } catch {
      setStopState("failed");
    }
  };

  /**
   * Cambiar de modelo viaja por el canal de control de la sesión (como
   * detener): el daemon reenvía y la sesión aplica pi.setModel(). El
   * selector solo existe si la sesión publicó su catálogo (models).
   */
  const switchModel = async (target: { provider: string; id: string }) => {
    if (!isReachable || modelState === "switching") return;
    setModelMenuOpen(false);
    setModelState("switching");
    try {
      const response = await fetch("./model", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId, provider: target.provider, id: target.id })
      });
      if (response.ok) {
        setModelState("switched");
        setSweepKey((k) => k + 1);
      } else {
        setModelState("failed");
      }
    } catch {
      setModelState("failed");
    }
  };

  // /compact y /reload (T5, verificado R5): también viajan por el canal de
  // control propio; el daemon solo reenvía y la sesión ejecuta su ctx.
  const compactSession = async () => {
    if (!isReachable) return;
    setComposerMenu({ kind: "closed" });
    setCommandNotice("Compactando…");
    try {
      const response = await fetch("./compact", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId })
      });
      setCommandNotice(
        response.ok ? "contexto compactado" : "no se pudo compactar (esa sesión no tiene canal de control abierto)"
      );
    } catch {
      setCommandNotice("no se pudo compactar (esa sesión no tiene canal de control abierto)");
    }
  };

  const reloadSession = async () => {
    if (!isReachable) return;
    setComposerMenu({ kind: "closed" });
    setCommandNotice("Recargando sesión…");
    try {
      const response = await fetch("./reload", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId })
      });
      setCommandNotice(
        response.ok ? "sesión recargada" : "no se pudo recargar (esa sesión no tiene canal de control abierto)"
      );
    } catch {
      setCommandNotice("no se pudo recargar (esa sesión no tiene canal de control abierto)");
    }
  };

  // Adjuntar imagen (T6): se achica en canvas hasta entrar en el tope del
  // daemon y viaja en base64 jpeg por POST ./image; el borrador actual, si
  // hay, va como caption y se limpia solo si el envío se aceptó.
  const handleImageFile = async (file: File | null) => {
    if (!file || !isReachable) return;
    if (!isImageMimeAllowed(file.type)) {
      setCommandNotice("ese archivo no es una imagen soportada (jpeg/png/webp/gif)");
      return;
    }
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      const plan = planImageResize(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      const encode = (width: number, height: number, quality: number): string => {
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("sin contexto 2d");
        context.drawImage(bitmap as ImageBitmap, 0, 0, width, height);
        return canvas.toDataURL("image/jpeg", quality);
      };
      let dataUrl = encode(plan.width, plan.height, 0.82);
      for (const quality of [0.7, 0.58, 0.46]) {
        if (dataUrl.length <= MAX_IMAGE_BASE64_CHARS) break;
        dataUrl = encode(plan.width, plan.height, quality);
      }
      if (dataUrl.length > MAX_IMAGE_BASE64_CHARS) {
        dataUrl = encode(
          Math.max(1, Math.round(plan.width / 2)),
          Math.max(1, Math.round(plan.height / 2)),
          0.6
        );
      }
      const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
      if (data.length > MAX_IMAGE_BASE64_CHARS) {
        setCommandNotice("la imagen es demasiado grande aun achicada");
        return;
      }
      setPendingImage({ preview: dataUrl, mediaType: "image/jpeg", data });
      setCommandNotice("imagen adjunta — se enviará con tu mensaje");
    } catch {
      setCommandNotice("no se pudo leer la imagen");
    } finally {
      bitmap?.close();
    }
  };

  // Responder una aprobación (T7): el texto formateado va al borrador (red
  // de seguridad si la sesión todavía no escucha respuestas externas) y a
  // POST ./answer, que lo entrega a la tool bloqueada por el canal de
  // control cuando gentle-pi exponga el hook acordado.
  const submitApprovalAnswer = async (
    answers: Record<number, number[]>,
    customAnswers: Record<number, string>
  ) => {
    const questions = approvals[0]?.questions ?? [];
    const lines: string[] = [];
    questions.forEach((question, index) => {
      const labels = (answers[index] ?? []).map((optionIndex) => question.options[optionIndex]).filter(Boolean);
      const custom = customAnswers?.[index]?.trim();
      const parts = [...labels, ...(custom ? [custom] : [])];
      if (parts.length > 0) lines.push(`${question.q}: ${parts.join(", ")}`);
    });
    const text = lines.join("\n");
    if (!text) {
      setCommandNotice("elige una opción o escribe una respuesta para responder");
      return;
    }
    if (!isReachable) {
      setDraft(text);
      setCommandNotice("sin conexión con la sesión — la respuesta quedó en el borrador");
      return;
    }
    try {
      const response = await fetch("./answer", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId, text })
      });
      if (response.ok) {
        setCommandNotice(null);
      } else {
        setDraft(text);
        setCommandNotice("no llegó la respuesta a la sesión — quedó en el borrador para enviar");
      }
    } catch {
      setDraft(text);
      setCommandNotice("no llegó la respuesta a la sesión — quedó en el borrador para enviar");
    }
  };

  useLayoutEffect(() => {
    if (!modelMenuOpen) return;
    const trigger = modelRef.current;
    if (!trigger) return;
    const t = trigger.getBoundingClientRect();
    setModelMenuPos({
      left: Math.max(8, Math.min(t.left, window.innerWidth - 220)),
      bottom: window.innerHeight - t.top + 8,
      maxHeight: Math.max(120, Math.min(420, t.top - 16))
    });
  }, [modelMenuOpen, model, provider]);

  useLayoutEffect(() => {
    if (!contextOpen) return;
    const trigger = contextRef.current;
    if (!trigger) return;
    const t = trigger.getBoundingClientRect();
    const width = Math.min(300, window.innerWidth - 24);
    setContextMenuPos({
      left: Math.max(12, Math.min(t.left, window.innerWidth - width - 12)),
      bottom: window.innerHeight - t.top + 8,
      maxHeight: Math.max(160, Math.min(440, t.top - 16))
    });
  }, [contextOpen, entries.length]);

  type ComposerMenuItem = {
    key: string;
    glyph: "clip" | "at" | "slash" | "up" | "dir";
    label: string;
    desc?: string;
    disabled?: boolean;
    onSelect: () => void;
  };

  const closeComposerMenus = () => {
    setComposerMenu({ kind: "dismissed" });
  };

  const insertToken = (insertion: string) => {
    setDraft((previous) => replacePromptToken(previous, promptToken, insertion));
    setComposerMenu({ kind: "closed" });
    draftRef.current?.focus({ preventScroll: true });
  };

  const composerMenuItems: ComposerMenuItem[] = [];
  if (activeMenu === "at") {
    if (!menuQuery || "adjuntar imagen foto captura".includes(menuQuery)) {
      composerMenuItems.push({
        key: "attach-image",
        glyph: "clip",
        label: "Adjuntar imagen",
        desc: "Sube una foto o captura",
        onSelect: () => {
          closeComposerMenus();
          fileInputRef.current?.click();
        }
      });
    }
    if (!menuQuery || "comandos acciones".includes(menuQuery)) {
      if (composerMenu.kind === "plus") {
        composerMenuItems.push({
          key: "open-commands",
          glyph: "slash",
          label: "Comandos",
          desc: "Acciones y comandos de Ressy-Agents",
          onSelect: () => {
            setComposerMenu({ kind: "commands" });
          }
        });
      }
    }
    for (const peer of peerSessions ?? []) {
      if (menuQuery && !peer.name.toLowerCase().includes(menuQuery)) continue;
      composerMenuItems.push({
        key: `peer:${peer.sessionId}`,
        glyph: "at",
        label: peer.name,
        desc: "Sesión abierta",
        onSelect: () => insertToken(`@${peer.name}`)
      });
    }
    if (filesPath && !menuQuery) {
      composerMenuItems.push({
        key: "dir-up",
        glyph: "up",
        label: "Subir carpeta",
        desc: filesPath,
        onSelect: () => setFilesPath(filesPath.split("/").slice(0, -1).join("/"))
      });
    }
    for (const entry of fileEntries) {
      if (menuQuery && !entry.name.toLowerCase().includes(menuQuery) && !entry.path.toLowerCase().includes(menuQuery)) {
        continue;
      }
      if (entry.type === "dir") {
        composerMenuItems.push({
          key: `dir:${entry.path}`,
          glyph: "dir",
          label: `${entry.name}/`,
          desc: "Carpeta",
          onSelect: () => setFilesPath(entry.path)
        });
      } else {
        composerMenuItems.push({
          key: `file:${entry.path}`,
          glyph: "at",
          label: entry.name,
          desc: entry.path !== entry.name ? entry.path : undefined,
          onSelect: () => insertToken(`@${entry.path}`)
        });
      }
    }
  } else if (activeMenu === "slash") {
    const builtinCommands: ComposerMenuItem[] = [
      {
        key: "cmd:stop",
        glyph: "slash",
        label: "/stop",
        desc: "detener el turno",
        disabled: !canStop,
        onSelect: () => {
          closeComposerMenus();
          void stopSession();
        }
      },
      {
        key: "cmd:model",
        glyph: "slash",
        label: "/model",
        desc: "cambiar de modelo",
        disabled: !(models?.length),
        onSelect: () => {
          closeComposerMenus();
          setModelMenuOpen(true);
        }
      },
      {
        key: "cmd:compact",
        glyph: "slash",
        label: "/compact",
        desc: "compactar el contexto",
        onSelect: () => {
          closeComposerMenus();
          void compactSession();
        }
      },
      {
        key: "cmd:reload",
        glyph: "slash",
        label: "/reload",
        desc: "recargar la sesión",
        onSelect: () => {
          closeComposerMenus();
          void reloadSession();
        }
      }
    ];
    for (const item of builtinCommands) {
      if (menuQuery && !item.label.slice(1).toLowerCase().startsWith(menuQuery)) continue;
      composerMenuItems.push(item);
    }
    for (const command of commands ?? []) {
      if (menuQuery && !command.name.toLowerCase().startsWith(menuQuery)) continue;
      composerMenuItems.push({
        key: `session-cmd:${command.name}`,
        glyph: "slash",
        label: `/${command.name}`,
        desc: command.description,
        onSelect: () => insertToken(`/${command.name}`)
      });
    }
  }

  useEffect(() => {
    setActiveMenuIndex(0);
  }, [activeMenu, menuQuery, filesPath]);

  useLayoutEffect(() => {
    if (!activeMenu || composerMenuItems.length === 0) {
      setMenuRowBox(null);
      return;
    }
    const clamped = Math.min(activeMenuIndex, composerMenuItems.length - 1);
    const target = menuRowRefs.current[clamped];
    if (target) {
      setMenuRowBox({ top: target.offsetTop, height: target.offsetHeight });
    }
  }, [activeMenu, menuQuery, activeMenuIndex, composerMenuItems.length, filesPath]);

  const canSend =
    isReachable &&
    (draft.trim().length > 0 || Boolean(pendingImage)) &&
    sendState.kind !== "sending";

  useLayoutEffect(() => {
    if (!modelMenuOpen) return;
    const item = selectedModelRef.current;
    const menu = item?.parentElement;
    if (!item || !menu) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  }, [modelMenuOpen, model, provider]);

  const isComposerMenuExplicit = composerMenu.kind === "plus" || composerMenu.kind === "commands";
  const isPlusOpen = composerMenu.kind === "plus";

  useEffect(() => {
    if (!modelMenuOpen && !contextOpen && !isComposerMenuExplicit) return;
    const close = (event: PointerEvent) => {
      if (!(event.target as Element).closest("[data-composer]")) {
        setModelMenuOpen(false);
        setContextOpen(false);
        setComposerMenu((current) =>
          current.kind === "plus" || current.kind === "commands" ? { kind: "closed" } : current
        );
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModelMenuOpen(false);
        setContextOpen(false);
      }
    };
    document.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [modelMenuOpen, contextOpen, isComposerMenuExplicit]);

  useEffect(() => {
    if (!previewImage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") withViewTransition(() => setPreviewImage(null));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewImage]);

  const groupedEntries = groupAssistantEntries(entries);
  const showPartial = Boolean(
    effectivePartial &&
      isSessionActive(activity) &&
      !entries.some((e) => e.text === effectivePartial.text)
  );
  const renderedEntries = (() => {
    if (!effectivePartial || !showPartial) return groupedEntries;
    const last = groupedEntries[groupedEntries.length - 1];
    if (last && last.role === "assistant" && !(last.tools && last.tools.length > 0)) {
      const thinking = [last.thinking, effectivePartial.thinking].filter(Boolean).join("\n\n");
      const text = [last.text, effectivePartial.text]
        .filter((part) => part && part.trim().length > 0)
        .join("\n\n");
      return [
        ...groupedEntries.slice(0, -1),
        { ...last, thinking: thinking || undefined, text, partial: true }
      ];
    }
    return [...groupedEntries, { ...effectivePartial, partial: true }];
  })();

  const currentModelName = (() => {
    const found = models?.find((candidate) => candidate.provider === provider && candidate.id === model);
    return found?.name ?? model ?? "modelo";
  })();

  const contextUsage = (() => {
    const last = [...renderedEntries].reverse().find((entry) => entry.role === "assistant" && entry.usage);
    if (!last?.usage) return null;
    const used = last.usage.input + last.usage.cacheRead + last.usage.cacheWrite;
    const windowTokens = models?.find((candidate) => candidate.provider === provider && candidate.id === model)
      ?.contextWindow;
    const pct = windowTokens ? Math.min(100, Math.round((used / windowTokens) * 100)) : null;
    const matchedLastModel = last.model
      ? models?.find((candidate) => candidate.id === last.model)
      : undefined;
    const modelName = matchedLastModel?.name ?? currentModelName ?? last.model;
    return { used, window: windowTokens, pct, usage: last.usage, modelName };
  })();
  const currentEffort = effortOverride ?? thinkingLevel ?? threadThinkingLevel ?? null;
  const contextBarColor = !contextUsage || contextUsage.pct === null
    ? "var(--line-strong)"
    : contextUsage.pct >= 90
      ? "var(--red)"
      : contextUsage.pct >= 70
        ? "var(--orange)"
        : "var(--accent)";

  const applyEffort = async (level: string) => {
    setEffortOverride(level);
    setContextOpen(false);
    try {
      const response = await fetch("./thinking", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId, level })
      });
      if (!response.ok) throw new Error(`http ${response.status}`);
      pushToast(`Esfuerzo actualizado: ${EFFORT_LEVELS.find((item) => item.value === level)?.label ?? level}`, "success");
    } catch {
      setEffortOverride(null);
      pushToast("No se pudo cambiar el esfuerzo (esa sesión no tiene canal de control abierto)", "error");
    }
  };

  return (
    <div
      ref={rootRef}
      className={`anim-chat-enter mx-auto flex ${embedded ? "h-full max-w-none" : "h-dvh max-w-[52rem]"} w-full flex-col overflow-hidden bg-canvas md:flex-row`}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {showDebug && (
        <div className="pointer-events-none fixed bottom-0 left-0 z-[60] bg-black/80 px-2 py-1 font-mono text-[10px] text-white">
          {debugInfo}
        </div>
      )}
      {!embedded && (
      <header className="flex w-full max-w-full min-w-0 overflow-x-hidden min-h-[52px] shrink-0 touch-none items-center gap-2 border-b border-line bg-canvas px-3 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] sm:px-6">
        {!embedded && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Volver a sesiones"
            className="btn-spring flex size-11 items-center justify-center rounded-full text-ink hover:bg-hover active:bg-inset"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-ink"
              aria-hidden="true"
            >
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-[16px] font-medium text-ink">{name || sessionId}</h2>
            {isSubagent && <span className="roam-subagent-badge">Subagente</span>}
            {hostBadge && <span className="roam-host-badge">{hostBadge}</span>}
          </div>
          {isSubagent ? (
            <p className="truncate text-[12.5px] text-ink-3">
              {[
                provider && provider !== "unknown" && model && model !== "unknown"
                  ? `${provider}/${model}`
                  : model && model !== "unknown"
                    ? model
                    : null,
                thinkingLevel || null,
                headerNote || null
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : (
            headerNote !== "" && <p className="text-[13px] text-ink-3">{headerNote}</p>
          )}
        </div>
        {onToggleBrowser && (
          <button
            type="button"
            onClick={onToggleBrowser}
            aria-label={browserOpen ? "Ocultar navegador en vivo" : "Abrir navegador en vivo"}
            aria-pressed={browserOpen}
            title={browserOpen ? "Ocultar navegador en vivo" : "Abrir navegador en vivo"}
            className={`btn-spring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control ${
              browserOpen
                ? "bg-hover text-ink ring-1 ring-line"
                : "text-ink-2 hover:bg-hover hover:text-ink"
            }`}
          >
            <svg
              width="18"
              height="18"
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
          </button>
        )}
        {!embedded && onOpenFiles && (
          <button
            type="button"
            onClick={onOpenFiles}
            aria-label="Ver archivos del proyecto"
            title="Ver archivos del proyecto"
            className="btn-spring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink"
          >
            <svg
              width="18"
              height="18"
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
          </button>
        )}
        {!embedded && onOpenGit && (
          <button
            type="button"
            onClick={onOpenGit}
            aria-label="Ver grafo y ramas de git"
            title="Ver grafo y ramas de git"
            className="btn-spring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink"
          >
            <svg
              width="18"
              height="18"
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
          </button>
        )}
        {!embedded && <ThemeToggle />}
      </header>
      )}

      {todos.length > 0 && (
        <div
          className={`max-h-[40vh] shrink-0 overflow-x-hidden overflow-y-auto border-b border-line bg-canvas px-3 py-1.5 sm:px-6 ${
            browserOpen ? "" : "md:hidden"
          }`}
        >
          <div className="mx-auto w-full max-w-[48rem]">
            <TodoTasks tasks={todos} defaultOpen={false} />
          </div>
        </div>
      )}
      <div
        ref={msgsRef}
        className="flex min-h-0 flex-1 flex-col touch-pan-y overflow-x-hidden overflow-y-auto px-3 py-3 sm:px-6"
        style={{ paddingBottom: keyboardHeight }}
      >
        <div ref={contentRef} className="mx-auto flex min-w-0 w-full max-w-[48rem] flex-col gap-3">
        {error !== "" && (
          <p role="status" className="anim-panel-enter text-center text-[12px] text-ink-3">
            {error}
          </p>
        )}
        {initialLoading && !isStarting && renderedEntries.length === 0 && (
          <div className="flex flex-col gap-3 py-2" aria-label="Cargando conversación" role="status">
            <div className="flex justify-end pl-6 sm:pl-12" aria-hidden="true">
              <div className="relative max-w-[min(90%,40rem)] sm:max-w-[min(80%,40rem)]">
                <div className="anim-skeleton absolute inset-0 rounded-[14px]" />
                <p className="invisible relative px-4 py-2.5 text-[17px] leading-[1.45]">
                  Mensaje anterior del usuario ocupando su lugar real
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-1.5 pr-6 sm:pr-12" aria-hidden="true">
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
            <div className="flex justify-end pl-6 sm:pl-12" aria-hidden="true">
              <div className="relative max-w-[min(90%,40rem)] sm:max-w-[min(80%,40rem)]">
                <div className="anim-skeleton absolute inset-0 rounded-[14px]" />
                <p className="invisible relative px-4 py-2.5 text-[17px] leading-[1.45]">
                  Último mensaje
                </p>
              </div>
            </div>
          </div>
        )}
        {renderedEntries.length === 0 && echoes.length === 0 && (!initialLoading || isStarting) && error === "" && (
          isSubagent ? (
            <div className="anim-panel-enter flex flex-col items-center justify-center gap-2 px-4 py-10 text-center" role="status">
              <BotIcon state="working" />
              <p className="text-[15px] font-medium text-ink">Subagente en curso</p>
              <p className="max-w-[34ch] text-[13px] leading-[1.5] text-ink-3">
                {[
                  provider && provider !== "unknown" && model && model !== "unknown"
                    ? `${provider}/${model}`
                    : model && model !== "unknown"
                      ? model
                      : "Esperando actividad del subagente…",
                  thinkingLevel ? `esfuerzo ${thinkingLevel}` : null
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
          ) : (
            <div className="anim-panel-enter flex flex-col items-center justify-center gap-2 px-4 py-10 text-center" role="status">
              <BotIcon state={activity === "starting" ? "working" : "idle"} />
              <p className="text-[15px] font-medium text-ink">
                {isStarting ? "Conectando con Pi…" : "Sesión lista"}
              </p>
              <p className="max-w-[34ch] text-[13px] leading-[1.5] text-ink-3">
                {isStarting
                  ? "Puedes escribir ahora; tu mensaje se enviará automáticamente."
                  : "Escribe tu primer mensaje para comenzar."}
              </p>
              {!isSubagent && !isStarting && workspaceId && onResumeSession && (
              <div className="mt-2 flex w-full max-w-[24rem] flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => (resumeOpen ? setResumeOpen(false) : void loadPreviousSessions())}
                  disabled={resumingId !== null}
                  aria-expanded={resumeOpen}
                  className="btn-spring inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-[13px] font-medium text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-50"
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
                    <path d="M3 12a9 9 0 1 0 2.64-6.36M3 3v6h6" />
                    <path d="M12 8v4l3 2" />
                  </svg>
                  <span>Retomar sesión anterior</span>
                </button>
                {resumeOpen && (
                  <div className="anim-panel-enter w-full rounded-[12px] border border-line bg-surface p-2 text-left shadow-card">
                    {resumeError !== "" && (
                      <InlineAlert role="alert" message={resumeError} onDismiss={() => setResumeError("")} className="mb-1.5" />
                    )}
                    {resumeLoading && (
                      <div role="status" aria-label="Cargando sesiones anteriores" className="flex flex-col gap-1 py-1">
                        {[0, 1].map((row) => (
                          <div key={row} className="relative overflow-hidden rounded-[8px]" aria-hidden="true">
                            <div className="anim-skeleton absolute inset-0" />
                            <div className="relative flex flex-col gap-0.5 px-2.5 py-1.5">
                              <div className="flex w-full items-baseline gap-2">
                                <p className="invisible min-w-0 flex-1 truncate text-[13px] font-medium leading-snug">sesión previa</p>
                                <p className="invisible shrink-0 text-[11px] leading-snug">30 dic</p>
                              </div>
                              <p className="invisible line-clamp-2 text-[12px] leading-[1.4]">Extracto invisible del último mensaje de la sesión anterior para reservar su alto real</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    {!resumeLoading && resumeError === "" && resumeSessions.length === 0 && (
                      <p className="px-2 py-1.5 text-[13px] text-ink-3">
                        No hay sesiones anteriores guardadas en este workspace.
                      </p>
                    )}
                    {resumeSessions.length > 0 && (
                      <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
                        {resumeSessions.map((item) => {
                          const alreadyOpen = isSessionAlreadyOpen(item.sessionId, openSessionIds);
                          const busy = resumingId === item.sessionId;
                          return (
                            <li key={item.sessionId}>
                              <button
                                type="button"
                                onClick={() => void handleResumePrevious(item)}
                                disabled={resumingId !== null || alreadyOpen}
                                className="btn-row-spring flex min-h-11 w-full flex-col items-start gap-0.5 rounded-control px-2.5 py-1.5 text-left hover:bg-hover disabled:opacity-50"
                              >
                                <span className="flex w-full items-baseline gap-2">
                                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                    {item.name}
                                  </span>
                                  {alreadyOpen && (
                                    <span className="shrink-0 rounded-full bg-field px-1.5 py-0.5 text-[10px] font-medium text-ink-3">
                                      Abierta
                                    </span>
                                  )}
                                  <span className="shrink-0 text-[11px] text-ink-3">
                                    {formatWorkspaceSessionDate(item.updatedAt)}
                                  </span>
                                </span>
                                {item.preview !== "" && (
                                  <span className="line-clamp-2 w-full text-[12px] leading-[1.4] text-ink-2">
                                    {item.preview}
                                  </span>
                                )}
                                {busy && (
                                  <span className="text-[11px] text-ink-3">Retomando…</span>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          )
        )}
        {renderedEntries.map((entry, entryIndex) => {
          const staggerMs = Math.min(Math.max(0, renderedEntries.length - 1 - entryIndex), 8) * 32;
          const enterStyle = { animationDelay: `${staggerMs}ms` };
          return entry.role === "user" ? (
            <div key={entry.id} className="anim-msg-enter flex min-w-0 justify-end pl-6 sm:pl-12" style={enterStyle}>
              <div className="w-fit min-w-0 max-w-[min(90%,40rem)] sm:max-w-[min(80%,40rem)] rounded-[14px] bg-field px-4 py-2.5 text-[17px] text-ink">
                {entry.images && entry.images.length > 0 && (
                  <div className="mb-1.5 flex flex-row flex-wrap gap-1.5">
                    {entry.images.map((image, index) => (
                      <button
                        key={index}
                        type="button"
                        onClick={() => withViewTransition(() => setPreviewImage(image))}
                        aria-label={`Ver imagen adjunta ${index + 1}`}
                        className="overflow-hidden rounded-[6px] border border-line transition-[transform,opacity] duration-150 hover:scale-[1.04] hover:opacity-90 active:scale-[0.94]"
                      >
                        <img
                          src={`data:${image.mediaType};base64,${image.data}`}
                          alt={`Adjunto ${index + 1}`}
                          className="size-16 object-cover"
                        />
                      </button>
                    ))}
                  </div>
                )}
                {entry.text && entry.text.trim().length > 0 && <MarkdownText text={entry.text} />}
              </div>
            </div>
          ) : entry.role === "command" ? (
            <div key={entry.id} className="anim-msg-enter flex min-w-0 max-w-full justify-start" style={enterStyle}>
              <div className="min-w-0 max-w-full rounded-[12px] border border-line bg-surface px-4 py-2.5 shadow-card">
                <div className="flex items-center gap-2 text-[13.5px] font-medium text-ink-3">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-field font-mono text-[10px] text-ink-2" aria-hidden="true">&gt;_</span>
                  <span className="truncate">{entry.command?.label || "Comando"}</span>
                  {entry.command?.status && (
                    <span className={`ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${entry.command.status === "exited" && entry.command.exitCode === 0 ? "bg-green-tint text-green" : "bg-red-tint text-red"}`}>
                      {entry.command.status}
                      {entry.command.exitCode !== undefined ? ` · ${entry.command.exitCode}` : ""}
                    </span>
                  )}
                </div>
                <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[14px] leading-[1.55] text-ink-2">{entry.text}</pre>
              </div>
            </div>
          ) : entry.role === "note" ? (
            (() => {
              const subagentResult = parseSubagentResultNote(entry.text);
              if (subagentResult) {
                return (
                  <div key={entry.id} className="anim-msg-enter min-w-0 max-w-full pr-0 sm:pr-8" style={enterStyle}>
                    <SubagentResultCard result={subagentResult} />
                  </div>
                );
              }
              return (
                <div
                  key={entry.id}
                  className="anim-msg-enter min-w-0 max-w-full pr-0 text-left text-[12px] leading-[1.4] text-ink-3 sm:pr-8"
                  style={enterStyle}
                >
                  <MarkdownText text={entry.text} small />
                </div>
              );
            })()
          ) : (
            <div key={entry.id} className="anim-msg-enter flex min-w-0 max-w-full flex-col gap-1 pr-0 sm:pr-8" style={enterStyle}>
              {entry.thinking && (
                <ThinkingState
                  variant="Reasoning"
                  rows={thinkingToRows(entry.thinking)}
                  active="Pensando…"
                  done="Pensamiento"
                  settled={!entry.partial}
                />
              )}
              {entry.tools && entry.tools.length > 0 && (
                <ToolChips
                  steps={entry.tools.map(toolToStep)}
                  active={entryIndex === renderedEntries.length - 1 && isSessionActive(activity)}
                  onPreviewImage={(image) => withViewTransition(() => setPreviewImage(image))}
                />
              )}
              {entry.text && entry.text.trim().length > 0 && (
                <div className="min-w-0 max-w-full py-0 text-ink">
                  {entry.partial ? (
                    <StreamingText
                      tokens={textToTokens(entry.text)}
                      fullText={entry.text}
                      onRetry={() => void load(false)}
                    />
                  ) : (
                    <>
                      <MarkdownText text={entry.text} />
                      <MessageActions text={entry.text} onRetry={() => void load(false)} />
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {echoes.map((echo) => (
          <div key={echo.id} className="anim-msg-enter flex min-w-0 justify-end pl-6 sm:pl-12">
            <div className="w-fit min-w-0 max-w-[min(90%,40rem)] sm:max-w-[min(80%,40rem)] rounded-[14px] bg-field px-4 py-2.5 text-[17px] text-ink-3 opacity-60 transition-[color,opacity] duration-300" title="Todavía no lo lee el agente">
              <MarkdownText text={echo.text} />
            </div>
          </div>
        ))}
        {isWorking && !(isStarting && renderedEntries.length === 0 && echoes.length === 0) && (
          <WorkIndicator label={workIndicatorLabel} />
        )}
        </div>
      </div>

      {primaryApproval && (
        <div
          className="relative z-20 h-0 shrink-0"
          style={{
            transform: keyboardHeight > 0 ? `translateY(-${keyboardHeight}px)` : "none"
          }}
        >
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-2 sm:px-6"
            role="status"
          >
            {primaryApproval.kind === "confirm" ? (
              <div className="pointer-events-auto mx-auto flex w-full max-w-[48rem] justify-center">
                <div className="max-h-[60vh] w-full max-w-[480px] overflow-y-auto p-2">
                  <ApprovalConfirm
                    title={primaryApproval.summary}
                    message={primaryApproval.message ?? ""}
                    state={confirmState}
                    onAnswer={(granted) => void answerConfirm(granted)}
                  />
                </div>
              </div>
            ) : primaryApproval.questions && primaryApproval.questions.length > 0 ? (
              <div className="pointer-events-auto mx-auto max-h-[60vh] w-full max-w-[48rem] overflow-y-auto p-2">
                <ApprovalCard
                  key={primaryApproval.id}
                  questions={primaryApproval.questions}
                  onSubmitted={(answers, customAnswers) => {
                    void submitApprovalAnswer(answers, customAnswers);
                  }}
                />
              </div>
            ) : (
              <p className="pointer-events-auto mx-auto w-full max-w-[48rem] rounded-[12px] border border-line bg-surface/95 px-3.5 py-2.5 text-[13.5px] text-ink shadow-overlay backdrop-blur-md">
                {approvals.length} pendiente{approvals.length === 1 ? "" : "s"}: {primaryApproval.summary}
              </p>
            )}
          </div>
        </div>
      )}
      {!isSubagent && (
      <div
        className="w-full min-w-0 shrink-0 overflow-x-clip bg-canvas px-3 pb-2 pt-2 sm:px-6"
        style={{
          // Con el teclado abierto el inset del home indicator es espacio muerto
          // encima de él: se anula, como documenta la guía de teclado de iOS.
          paddingBottom: keyboardHeight > 0 ? "0.5rem" : "max(0.5rem, env(safe-area-inset-bottom))",
          transform: keyboardHeight > 0 ? `translateY(-${keyboardHeight}px)` : "none"
        }}
      >
        {!isReachable && (
          <InlineAlert
            tone="info"
            role="status"
            message={disabledReason}
            className="mx-auto mb-2 w-full max-w-[48rem]"
          />
        )}
        <div ref={composerAnchorRef} data-composer className="relative mx-auto w-full max-w-[48rem]">
          {/* unified @ sources / / commands gliding popover */}
          {activeMenu !== null && (
            <div
              role="listbox"
              aria-label={activeMenu === "at" ? "Fuentes y archivos" : "Comandos"}
              className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-80 overflow-y-auto rounded-[10px] border border-line bg-surface p-1 shadow-raised"
              style={{ animation: "pop-in 180ms cubic-bezier(0.23,1,0.32,1) both", transformOrigin: "bottom center" }}
            >
              <div key={activeMenu} className="anim-panel-enter relative">
                {menuRowBox && composerMenuItems.length > 0 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 rounded-[7px] bg-hover"
                    style={{
                      height: menuRowBox.height,
                      transform: `translateY(${menuRowBox.top}px)`,
                      transition: "transform 180ms cubic-bezier(0.23,1,0.32,1)"
                    }}
                  />
                )}
                {composerMenuItems.length === 0 && !(activeMenu === "at" && filesError) ? (
                  <p className="px-2.5 py-2 text-[13px] text-ink-3">Sin coincidencias</p>
                ) : (
                  composerMenuItems.map((item, idx) => (
                    <button
                      key={item.key}
                      ref={(el) => {
                        menuRowRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={idx === activeMenuIndex}
                      aria-label={item.label}
                      disabled={item.disabled}
                      onMouseEnter={() => setActiveMenuIndex(idx)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => item.onSelect()}
                      className="btn-row-spring relative flex h-9 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13.5px] text-ink disabled:opacity-40"
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center text-ink-2" aria-hidden="true">
                        {item.glyph === "clip" ? (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
                        ) : item.glyph === "up" ? (
                          <span className="font-mono text-[12px] text-ink-3">↑</span>
                        ) : item.glyph === "dir" ? (
                          <span className="font-mono text-[12px] text-ink-3">/</span>
                        ) : item.glyph === "slash" ? (
                          <span className="font-mono text-[12px] text-ink-3">/</span>
                        ) : (
                          <span className="font-mono text-[12px] text-ink-3">@</span>
                        )}
                      </span>
                      <span className="shrink-0 font-medium text-ink">{item.label}</span>
                      {item.desc && <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">{item.desc}</span>}
                    </button>
                  ))
                )}
                {activeMenu === "at" && filesError && (
                  <p role="status" className="mx-1 my-1 rounded-[8px] bg-red-tint px-2.5 py-1.5 text-[12.5px] font-medium text-red first-letter:uppercase">
                    no se pudieron listar los archivos de esta sesión
                  </p>
                )}
              </div>
            </div>
          )}

          {/* compact context & effort popover anchored to the Ctx chip */}
          {contextOpen && contextUsage && (
            <div
              className="fixed z-[100] w-[300px] max-w-[calc(100vw-24px)] max-h-[70vh] overflow-y-auto overscroll-contain rounded-[12px] border border-line bg-surface p-3.5 shadow-overlay"
              style={{
                left: contextMenuPos.left,
                bottom: contextMenuPos.bottom,
                maxHeight: contextMenuPos.maxHeight,
                animation: "pop-in 180ms cubic-bezier(0.23,1,0.32,1) both",
                transformOrigin: "bottom left"
              }}
              role="dialog"
              aria-label="Contexto y esfuerzo del modelo"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-ink">Contexto usado</h3>
                <button
                  type="button"
                  aria-label="Cerrar contexto"
                  onClick={() => setContextOpen(false)}
                  className="btn-spring flex size-7 shrink-0 items-center justify-center rounded-[6px] text-ink-3 hover:bg-hover hover:text-ink"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg>
                </button>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-hover">
                <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${contextUsage.pct ?? 0}%`, background: contextBarColor }} />
              </div>
              <dl className="mt-2.5 flex flex-col gap-1 text-[12.5px] leading-[1.5] text-ink-2">
                <div className="flex justify-between gap-3">
                  <dt>Usado</dt>
                  <dd className="tabular-nums text-ink">
                    {formatTokenCount(contextUsage.used)}
                    {contextUsage.window ? ` de ${formatTokenCount(contextUsage.window)} tokens` : " tokens"}
                    {contextUsage.pct !== null ? ` (${contextUsage.pct}%)` : ""}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Último turno</dt>
                  <dd className="tabular-nums text-ink">
                    entrada {formatTokenCount(contextUsage.usage.input)} · salida {formatTokenCount(contextUsage.usage.output)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Caché</dt>
                  <dd className="tabular-nums text-ink">
                    lectura {formatTokenCount(contextUsage.usage.cacheRead)} · escritura {formatTokenCount(contextUsage.usage.cacheWrite)}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Modelo</dt>
                  <dd className="min-w-0 truncate text-ink">{contextUsage.modelName}</dd>
                </div>
              </dl>
              {!contextUsage.window && (
                <p className="mt-2 text-[12px] leading-[1.45] text-ink-3">
                  El modelo actual no declara su ventana de contexto; se muestra solo el uso del último turno.
                </p>
              )}
              <div className="mt-3 border-t border-line pt-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-ink">Esfuerzo de razonamiento</h3>
                  {currentEffort && (
                    <span className="text-[12px] font-medium text-accent">
                      {EFFORT_LEVELS.find((item) => item.value === currentEffort)?.label ?? currentEffort}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5" role="listbox" aria-label="Esfuerzo de razonamiento">
                  {EFFORT_LEVELS.map((level) => {
                    const selected = currentEffort === level.value;
                    return (
                      <button
                        key={level.value}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={!isReachable}
                        onClick={() => void applyEffort(level.value)}
                        className={`btn-spring inline-flex h-7 items-center gap-1 rounded-[7px] border px-2.5 text-[12.5px] disabled:opacity-40 ${selected ? "border-accent bg-accent-tint font-medium text-ink" : "border-line bg-canvas text-ink-2 hover:bg-hover hover:text-ink"}`}
                      >
                        <span>{level.label}</span>
                        {selected && (
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-accent"><path d="M20 6L9 17l-5-5" /></svg>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          {modelMenuOpen && (
            <div
              className="fixed z-[100] w-52 overflow-y-auto overscroll-contain rounded-[10px] border border-line bg-surface p-1 shadow-overlay"
              style={{ left: modelMenuPos.left, bottom: modelMenuPos.bottom, maxHeight: modelMenuPos.maxHeight, animation: "pop-in 180ms cubic-bezier(0.23,1,0.32,1) both", transformOrigin: "bottom left" }}
            >
              <GlideMenu highlightClassName="inset-x-0 rounded-[7px] bg-hover">
                {(models ?? []).map((candidate) => {
                  const isCurrent = candidate.provider === provider && candidate.id === model;
                  return (
                    <button
                      key={`${candidate.provider}/${candidate.id}`}
                      ref={isCurrent ? selectedModelRef : undefined}
                      type="button"
                      data-menu-row
                      disabled={modelState === "switching"}
                      onClick={() => void switchModel(candidate)}
                      className="btn-row-spring relative flex h-9 w-full items-center justify-between gap-2 rounded-[7px] px-2.5 text-left text-[13px] text-ink disabled:opacity-40"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium leading-tight">{candidate.name ?? candidate.id}</span>
                        <span className="block truncate text-[11px] leading-tight text-ink-3">{candidate.provider}/{candidate.id}</span>
                      </span>
                      {isCurrent && <span aria-label="modelo actual" className="shrink-0 text-[12px] text-ink-2">✓</span>}
                    </button>
                  );
                })}
              </GlideMenu>
            </div>
          )}

          {/* PromptBar composer */}
          <div
            onPaste={(event) => {
              const files = Array.from(event.clipboardData?.items ?? [])
                .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
                .map((item) => item.getAsFile())
                .filter((file): file is File => Boolean(file));
              if (files.length === 0) return;
              event.preventDefault();
              void handleImageFile(files[0] ?? null);
            }}
            className="relative isolate flex flex-col gap-2 overflow-hidden rounded-[18px] border border-line bg-surface p-2 shadow-card transition-[border-color] duration-150 focus-within:border-line-strong"
          >
            {sweepKey > 0 && (
              <span
                key={sweepKey}
                aria-hidden="true"
                className="promptbar-rainbow-sweep pointer-events-none absolute inset-0 z-0"
              />
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              aria-hidden="true"
              tabIndex={-1}
              className="hidden"
              onChange={(event) => {
                void handleImageFile(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
            />
            {pendingImage && (
              <div className="relative z-10 flex items-center gap-2 px-1 pb-0.5">
                <div className="relative shrink-0">
                  <img
                    src={pendingImage.preview}
                    alt="Imagen adjunta"
                    className="size-12 rounded-[8px] object-cover ring-1 ring-line"
                  />
                  <button
                    type="button"
                    aria-label="Quitar imagen adjunta"
                    onClick={() => setPendingImage(null)}
                    className="btn-spring absolute -right-2.5 -top-2.5 flex size-9 items-center justify-center rounded-full bg-ink text-surface shadow-card"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg>
                  </button>
                </div>
                <span className="min-w-0 truncate text-[12px] text-ink-3">Imagen adjunta</span>
              </div>
            )}
            <div
              className="relative z-10 grid grid-cols-[44px_auto_minmax(0,1fr)_44px_44px] items-center gap-x-1 gap-y-1.5 sm:grid-cols-[28px_auto_minmax(0,1fr)_28px_28px]"
            >
              <button
                type="button"
                aria-label="Adjuntar imagen"
                aria-expanded={isPlusOpen}
                disabled={!isReachable}
                onMouseDown={() => { if (isReachable) triggerPreLift(); }}
                onClick={() => {
                  setModelMenuOpen(false);
                  setComposerMenu((current) => (current.kind === "plus" ? { kind: "closed" } : { kind: "plus" }));
                }}
                className={`btn-spring col-start-1 row-start-2 flex size-11 sm:size-7 shrink-0 items-center justify-center justify-self-start rounded-[8px] text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40 ${isPlusOpen ? "bg-hover text-ink" : ""}`}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                  className={`transition-transform duration-150 ${isPlusOpen ? "rotate-45" : ""}`}
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>

              <textarea
                ref={draftRef}
                rows={1}
                value={draft}
                disabled={!isReachable}
                onMouseDown={(event) => {
                  if (!isReachable) return;
                  triggerPreLift();
                  event.currentTarget.focus({ preventScroll: true });
                  event.preventDefault();
                }}
                placeholder="Escribe un mensaje…"
                aria-label={!isReachable ? disabledReason : "Mensaje para la sesión"}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setComposerMenu({ kind: "closed" });
                }}
                onKeyDown={(event) => {
                  if (activeMenu !== null && composerMenuItems.length > 0) {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setActiveMenuIndex((i) => (i + 1) % composerMenuItems.length);
                      return;
                    }
                    if (event.key === "ArrowUp") {
                      event.preventDefault();
                      setActiveMenuIndex((i) => (i - 1 + composerMenuItems.length) % composerMenuItems.length);
                      return;
                    }
                    if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      const chosen = composerMenuItems[Math.min(activeMenuIndex, composerMenuItems.length - 1)];
                      if (chosen && !chosen.disabled) chosen.onSelect();
                      return;
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      closeComposerMenus();
                      setContextOpen(false);
                      return;
                    }
                  }
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    if (isReachable) void send();
                  }
                }}
                className="col-span-full col-start-1 row-start-1 min-h-8 sm:min-h-7 min-w-0 w-full resize-none bg-transparent px-1.5 py-[5px] text-[16px] leading-[22px] sm:py-[4px] sm:text-[14px] sm:leading-[20px] text-ink outline-none [overflow-wrap:anywhere] placeholder:text-ink-3 disabled:opacity-50"
              />

              {(models?.length ?? 0) > 0 && (
                <button
                  ref={modelRef}
                  type="button"
                  aria-label="Cambiar modelo"
                  aria-expanded={modelMenuOpen}
                  disabled={!isReachable}
                  onMouseDown={() => { if (isReachable) triggerPreLift(); }}
                  onClick={() => {
                    setComposerMenu({ kind: "closed" });
                    setContextOpen(false);
                    setModelMenuOpen((open) => !open);
                  }}
                  className="btn-spring col-start-2 row-start-2 flex h-11 sm:h-7 max-w-44 shrink-0 items-center gap-1 justify-self-start rounded-[8px] px-2 text-[12.5px] font-medium text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40"
                >
                  <span className="truncate">{currentModelName}</span>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" className="shrink-0 text-ink-3"><path d="M6 9l6 6 6-6" /></svg>
                </button>
              )}

              {contextUsage && (
                <button
                  ref={contextRef}
                  type="button"
                  aria-expanded={contextOpen}
                  aria-label="Contexto y esfuerzo del modelo"
                  title="Contexto y esfuerzo"
                  disabled={!isReachable}
                  onClick={() => {
                    setContextOpen((open) => !open);
                    setModelMenuOpen(false);
                    setComposerMenu({ kind: "closed" });
                  }}
                  className="btn-spring col-start-3 row-start-2 flex h-11 sm:h-7 max-w-[9.5rem] shrink-0 items-center gap-1.5 justify-self-start rounded-[8px] px-2 text-[12px] font-medium text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40"
                >
                  <span className="h-1.5 w-8 shrink-0 overflow-hidden rounded-full bg-hover">
                    <span className="block h-full rounded-full" style={{ width: `${contextUsage.pct ?? 0}%`, background: contextBarColor }} />
                  </span>
                  <span className="truncate tabular-nums">
                    Ctx {formatTokenCount(contextUsage.used)}
                    {contextUsage.pct !== null ? ` · ${contextUsage.pct}%` : ""}
                  </span>
                </button>
              )}

              {canStop ? (
                <button
                  type="button"
                  aria-label="Detener"
                  disabled={stopState === "stopping"}
                  onMouseDown={() => { if (isReachable) triggerPreLift(); }}
                  onClick={() => void stopSession()}
                  className="btn-spring col-start-4 row-start-2 flex size-11 sm:size-7 shrink-0 items-center justify-center justify-self-center rounded-[8px] text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                </button>
              ) : dictationCtor !== null ? (
                <button
                  type="button"
                  aria-label={dictating ? "Detener dictado" : "Dictar"}
                  aria-pressed={dictating}
                  disabled={!isReachable}
                  onMouseDown={() => { if (isReachable) triggerPreLift(); }}
                  onClick={toggleDictation}
                  className={`btn-spring col-start-4 row-start-2 flex size-11 sm:size-7 shrink-0 items-center justify-center justify-self-center rounded-[8px] disabled:opacity-40 ${dictating ? "bg-accent-tint text-accent-ink" : "text-ink-2 hover:bg-hover hover:text-ink"}`}
                >
                  {dictating ? (
                    <span className="flex h-3.5 items-center gap-[2px]" aria-hidden="true">
                      <span className="promptbar-eq-bar h-3 w-[2px] rounded-full bg-current" style={{ animationDelay: "0ms" }} />
                      <span className="promptbar-eq-bar h-3.5 w-[2px] rounded-full bg-current" style={{ animationDelay: "150ms" }} />
                      <span className="promptbar-eq-bar h-2.5 w-[2px] rounded-full bg-current" style={{ animationDelay: "300ms" }} />
                    </span>
                  ) : (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3" /></svg>
                  )}
                </button>
              ) : (
                <span className="col-start-4 row-start-2 size-11 sm:size-7 justify-self-center" />
              )}

              <button
                type="button"
                aria-label="Enviar"
                disabled={!canSend}
                onMouseDown={() => { if (isReachable) triggerPreLift(); }}
                onClick={() => { if (isReachable) void send(); }}
                className="btn-spring col-start-5 row-start-2 flex size-11 sm:size-7 shrink-0 items-center justify-center justify-self-center rounded-[8px]"
                style={sendButtonStyle(canSend)}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
              </button>
            </div>
          </div>
        </div>
      </div>
      )}
      </div>
      {/* The right sidebar slot is always reserved on desktop: mounting it
          only when tasks exist recenters the column every time the task
          list appears (first todo written mid-session), disappears (list
          cleared) or arrives with the first thread fetch. Empty tasks show
          no content (and are aria-hidden), but the 320px slot stays put. */}
      <aside
        className={
          browserOpen
            ? "hidden"
            : "hidden w-80 shrink-0 flex-col border-l border-line bg-canvas md:flex"
        }
        aria-hidden={browserOpen || todos.length === 0}
      >
        {todos.length > 0 ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <TodoTasks tasks={todos} />
          </div>
        ) : initialLoading && renderedEntries.length === 0 && !isStarting ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
            <div className="flex items-center gap-2 p-1"><span className="relative w-14"><span className="anim-skeleton absolute inset-0 rounded-[5px]" /><span className="invisible relative text-[13px] font-medium">Tareas</span></span><span className="relative w-8"><span className="anim-skeleton absolute inset-0 rounded-[4px]" /><span className="invisible relative text-[13px]">1/3</span></span></div>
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
          </div>
        ) : null}
      </aside>
      {previewImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Imagen adjunta"
          className="anim-backdrop-enter fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => withViewTransition(() => setPreviewImage(null))}
        >
          <button
            type="button"
            aria-label="Cerrar imagen"
            onClick={() => withViewTransition(() => setPreviewImage(null))}
            className="btn-spring absolute right-4 top-4 flex size-10 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
          <img
            src={`data:${previewImage.mediaType};base64,${previewImage.data}`}
            alt="Imagen adjunta"
            className="anim-panel-enter max-h-[90vh] max-w-[95vw] rounded-[8px] object-contain shadow-overlay"
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
