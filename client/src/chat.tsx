import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useKeyboardHeight } from "./lib/use-keyboard-height";
import { useScrollLock } from "./lib/use-scroll-lock";
import { renderMarkdown } from "./lib/markdown";
import { pruneEchoes, type LocalEcho } from "./lib/echo";
import StreamingText, { MessageActions, textToTokens } from "./lib/streaming-text";
import WorkIndicator from "./lib/work-indicator";
import ThemeToggle from "./components/ThemeToggle";
import ToolChips, { type ToolStep } from "./components/ToolChips";
import TodoTasks, { type TodoTask } from "./components/TodoTasks";
import ApprovalCard, { type ApprovalQuestion } from "./components/primitives/ApprovalCard";
import ApprovalConfirm from "./components/primitives/ApprovalConfirm";
import ThinkingState, { type ThinkingRow } from "./components/primitives/ThinkingState";
import { isPinnedToBottom } from "./lib/pinned-scroll";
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
        "[&_pre]:my-1 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-[6px] [&_pre]:bg-field [&_pre]:p-2 [&_pre]:text-[12.5px] " +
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
}

async function fetchThread(token: string, sessionId: string, since?: string): Promise<{ entries: ChatEntry[]; todos: TodoTask[] }> {
  const params = new URLSearchParams({ sessionId });
  if (since) params.set("since", since);
  const response = await fetch(`./thread?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!response.ok) throw new Error(`http ${response.status}`);
  const body = (await response.json()) as { entries?: ChatEntry[]; todos?: TodoTask[] };
  return { entries: body.entries ?? [], todos: body.todos ?? [] };
}

/** Lo que la cabecera dice además del nombre: solo estados, no trabajo. */
export function headerState(activity: string, source?: string, reachable?: boolean): string {
  if (source === "transcript" || reachable === false) return "solo lectura";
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

/**
 * One assistant response per turn: consecutive assistant entries (a turn
 * writes one per model step/tool call) collapse into a single entry, with
 * every thinking block joined into one Pensamiento and the text joined into
 * one answer. User and note entries stay as separators.
 */
function groupAssistantEntries(entries: ChatEntry[]): ChatEntry[] {
  const grouped: ChatEntry[] = [];
  for (const entry of entries) {
    if (entry.role !== "assistant") {
      grouped.push(entry);
      continue;
    }
    const last = grouped[grouped.length - 1];
    if (last && last.role === "assistant" && !last.partial && !entry.partial) {
      const thinking = [last.thinking, entry.thinking].filter(Boolean).join("\n\n");
      const text = [last.text, entry.text].filter((part) => part && part.trim().length > 0).join("\n\n");
      const images = [...(last.images ?? []), ...(entry.images ?? [])];
      const tools = [...(last.tools ?? []), ...(entry.tools ?? [])];
      grouped[grouped.length - 1] = {
        ...last,
        thinking: thinking || undefined,
        text,
        ...(images.length > 0 ? { images } : {}),
        ...(tools.length > 0 ? { tools } : {}),
        partial: false
      };
    } else {
      grouped.push({ ...entry });
    }
  }
  return grouped;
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
  let icon = "run";
  let label = tool.name;
  let chip = tool.name;
  let mono = true;
  let detailMono = true;

  if (tool.name === "bash" || command) {
    icon = "run";
    label = "Ejecutar";
    chip = (command ?? tool.name).split("\n")[0].slice(0, 90);
  } else if (tool.name === "edit" || tool.name === "write") {
    icon = "write";
    label = tool.name === "write" ? "Escribir" : "Editar";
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
        .slice(0, 16)
        .map((line) => ({
          text: line.length > 200 ? `${line.slice(0, 200)}…` : line,
          ...(line.startsWith("+") ? { tone: "add" as const } : line.startsWith("-") ? { tone: "del" as const } : {})
        }))
    : tool.isError
    ? [{ text: "la herramienta falló" }]
    : [];
  return { icon, label, chip, mono, detailMono, detail, ...(tool.images && tool.images.length > 0 ? { images: tool.images } : {}) };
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
  token,
  onBack,
  embedded = false,
  provider,
  model,
  models,
  commands,
  peerSessions,
  source,
  reachable
}: {
  sessionId: string;
  name: string;
  activity: string;
  approvals: Array<{ id?: string; kind?: string; summary: string; message?: string; questions?: ApprovalQuestion[] }>;
  token: string;
  onBack: () => void;
  embedded?: boolean;
  provider?: string;
  model?: string;
  models?: Array<{ provider: string; id: string; name?: string }>;
  commands?: Array<{ name: string; description?: string; source: string }>;
  peerSessions?: Array<{ sessionId: string; name: string }>;
  source?: "published" | "attached" | "transcript";
  reachable?: boolean;
}) {
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [todos, setTodos] = useState<TodoTask[]>([]);
  const [echoes, setEchoes] = useState<LocalEcho[]>([]);
  const [partialEntry, setPartialEntry] = useState<ChatEntry | null>(null);
  const [isDocVisible, setIsDocVisible] = useState(() =>
    typeof document !== "undefined" ? document.visibilityState !== "hidden" : true
  );
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [sendState, setSendState] = useState<
    { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "closed" } | { kind: "failed"; status: string }
  >({ kind: "idle" });
  const [stopState, setStopState] = useState<"idle" | "stopping" | "stopped" | "failed">("idle");
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [filesPath, setFilesPath] = useState("");
  const [fileEntries, setFileEntries] = useState<Array<{ name: string; path: string; type: "dir" | "file" }>>([]);
  const [filesError, setFilesError] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelState, setModelState] = useState<"idle" | "switching" | "switched" | "failed">("idle");
  const [dictating, setDictating] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ mediaType: string; data: string } | null>(null);
  const [confirmSending, setConfirmSending] = useState(false);
  const [confirmResult, setConfirmResult] = useState<"granted" | "denied" | null>(null);
  const recognitionRef = useRef<DictationRecognition | null>(null);
  // El botón de dictar solo existe si el navegador reconoce voz (T2): sin
  // SpeechRecognition el control no se monta en vez de quedar muerto.
  const dictationCtor = useMemo(
    () => (typeof window === "undefined" ? null : pickSpeechRecognition(window)),
    []
  );
  const cursor = useRef<string | undefined>(undefined);
  const msgsRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const showDebug = new URLSearchParams(location.search).get("debug") === "1";
  const [debugInfo, setDebugInfo] = useState("");
  const { keyboardHeight, isKeyboardVisible, triggerPreLift } = useKeyboardHeight();
  useScrollLock(isKeyboardVisible);

  const confirmApproval = approvals.find((approval) => approval.kind === "confirm");
  const primaryApproval = confirmApproval ?? approvals[0];

  useEffect(() => {
    setConfirmResult(null);
    setConfirmSending(false);
  }, [primaryApproval?.id]);

  const answerConfirm = async (granted: boolean) => {
    if (confirmSending || confirmResult) return;
    setConfirmSending(true);
    try {
      const response = await fetch("./answer", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, text: granted ? "Yes" : "No" })
      });
      if (!response.ok) throw new Error(`answer ${response.status}`);
      setConfirmResult(granted ? "granted" : "denied");
    } catch {
      setCommandNotice("no se pudo responder el permiso (esa sesión no tiene canal de control abierto)");
    } finally {
      setConfirmSending(false);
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
        setTodos(fresh.todos);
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
      } catch {
        if (mountedRef.current) setError("sin conexión — reintentando…");
      }
    },
    [token, sessionId]
  );

  useEffect(() => {
    setEntries([]);
    setTodos([]);
    setEchoes([]);
    setPartialEntry(null);
    setError("");
    cursor.current = undefined;
    void load(true);
  }, [sessionId, token, load]);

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
        el.scrollTop = el.scrollHeight;
        pinnedRef.current = true;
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

  // Expanding a Pensamiento (or any other row) changes the content height
  // without changing the entries array: keep the view pinned to the bottom
  // while the reader was already at the bottom.
  useEffect(() => {
    const el = msgsRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  // The padded end must be consumed by scrolling the port itself: scrolling
  // a spacer that precedes the padding leaves it below the fold forever.
  useEffect(() => {
    if (isKeyboardVisible && msgsRef.current) {
      msgsRef.current.scrollTop = msgsRef.current.scrollHeight;
    }
  }, [isKeyboardVisible]);

  // The composer grows with the text up to a cap instead of scrolling one
  // row: reset, measure, clamp. Past the cap it scrolls inside (max-h-28).
  useEffect(() => {
    const el = draftRef.current;
    if (!el) return;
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

  const isReachable = reachable !== false;
  const disabledReason =
    source === "transcript"
      ? "Sesión de solo lectura — no se puede enviar"
      : "Sesión no alcanzable — no hay socket de presencia para enviar";

  const headerNote = headerState(activity, source, reachable);
  const working = workLabel(activity);
  // Mientras ya hay texto del asistente saliendo, el indicador estorba: el
  // revelado palabra por palabra ya está diciendo que trabaja.
  const isWorking = working !== "" && !partialEntry?.text;
  // Se puede detener mientras la sesión reporta trabajo, aunque ya esté
  // saliendo texto: por eso mira la actividad viva y no `isWorking`.
  const canStop = working !== "" && isReachable;

  // Reafirma el fondo por frame mientras la respuesta llega o el indicador
  // trabaja, solo si el usuario está al fondo.
  const hasPartial = Boolean(partialEntry);
  useEffect(() => {
    if (!isWorking && !hasPartial) return;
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
  }, [isWorking, hasPartial]);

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

  // Fuentes @ (T4): al abrir el panel se listan los archivos del proyecto
  // de ESTA sesión (GET /files acotado a su cwd en el daemon); navegar una
  // carpeta vuelve a pedir. Nada se cachea entre aperturas.
  useEffect(() => {
    if (!sourcesOpen) return;
    let cancelled = false;
    fetch(`./files?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(filesPath)}`, {
      headers: { Authorization: `Bearer ${token}` }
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
  }, [sourcesOpen, filesPath, sessionId, token]);

  const send = async () => {
    if (!isReachable) return;
    const text = draft.trim();
    if (!text) return;
    stopDictation();
    setEchoes((previous) => [...previous, { id: `local-${Date.now()}`, text, createdAt: Date.now() }]);
    setDraft("");
    setSendState({ kind: "sending" });
    try {
      const response = await fetch("./send", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, message: text })
      });
      if (response.ok) {
        setSendState({ kind: "sent" });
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
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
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
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, provider: target.provider, id: target.id })
      });
      setModelState(response.ok ? "switched" : "failed");
    } catch {
      setModelState("failed");
    }
  };

  // /compact y /reload (T5, verificado R5): también viajan por el canal de
  // control propio; el daemon solo reenvía y la sesión ejecuta su ctx.
  const compactSession = async () => {
    if (!isReachable) return;
    setCommandsOpen(false);
    try {
      const response = await fetch("./compact", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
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
    setCommandsOpen(false);
    try {
      const response = await fetch("./reload", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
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
      const caption = draft.trim();
      const response = await fetch("./image", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          sessionId,
          mediaType: "image/jpeg",
          data,
          ...(caption ? { text: caption } : {})
        })
      });
      if (!response.ok) throw new Error(`image ${response.status}`);
      setCommandNotice(caption ? "imagen enviada con tu mensaje" : "imagen enviada — llega como turno nuevo");
      if (caption) setDraft("");
    } catch {
      setCommandNotice("no se pudo enviar la imagen (esa sesión no tiene canal de control abierto)");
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
    setDraft(text);
    if (!isReachable) {
      setCommandNotice("sin conexión con la sesión — la respuesta quedó en el borrador");
      return;
    }
    try {
      const response = await fetch("./answer", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId, text })
      });
      setCommandNotice(
        response.ok
          ? "respuesta enviada a la sesión"
          : "no llegó la respuesta a la sesión — quedó en el borrador para enviar"
      );
    } catch {
      setCommandNotice("no llegó la respuesta a la sesión — quedó en el borrador para enviar");
    }
  };

  useEffect(() => {
    if (!previewImage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewImage(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewImage]);

  const groupedEntries = groupAssistantEntries(entries);
  const showPartial = Boolean(
    partialEntry &&
      isSessionActive(activity) &&
      !entries.some((e) => e.text === partialEntry.text)
  );
  const renderedEntries = (() => {
    if (!partialEntry || !showPartial) return groupedEntries;
    const last = groupedEntries[groupedEntries.length - 1];
    if (last && last.role === "assistant") {
      const thinking = [last.thinking, partialEntry.thinking].filter(Boolean).join("\n\n");
      const text = [last.text, partialEntry.text]
        .filter((part) => part && part.trim().length > 0)
        .join("\n\n");
      return [
        ...groupedEntries.slice(0, -1),
        { ...last, thinking: thinking || undefined, text, partial: true }
      ];
    }
    return [...groupedEntries, { ...partialEntry, partial: true }];
  })();

  return (
    <div
      ref={rootRef}
      className={`mx-auto flex ${embedded ? "h-full max-w-none" : "h-dvh max-w-[52rem]"} w-full flex-col overflow-hidden bg-canvas md:flex-row`}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {showDebug && (
        <div className="pointer-events-none fixed bottom-0 left-0 z-[60] bg-black/80 px-2 py-1 font-mono text-[10px] text-white">
          {debugInfo}
        </div>
      )}
      {!embedded && (
      <header className="flex min-h-[52px] shrink-0 touch-none items-center gap-2 border-b border-line bg-canvas px-3 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] sm:px-6">
        {!embedded && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Volver a sesiones"
            className="flex size-11 items-center justify-center rounded-full text-ink transition-colors duration-100 hover:bg-hover active:bg-inset"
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
          <h2 className="truncate text-[16px] font-medium text-ink">{name || sessionId}</h2>
          {headerNote !== "" && <p className="text-[13px] text-ink-3">{headerNote}</p>}
        </div>
        {!embedded && <ThemeToggle />}
      </header>
      )}

      {primaryApproval && (
        <div className="relative z-10 shrink-0 border-b border-line bg-canvas px-3 py-2.5 sm:px-6" role="status">
          {primaryApproval.kind === "confirm" ? (
            <div className="mx-auto w-full max-w-[48rem]">
              <ApprovalConfirm
                title={primaryApproval.summary}
                message={primaryApproval.message ?? ""}
                sending={confirmSending}
                result={confirmResult}
                onAnswer={(granted) => void answerConfirm(granted)}
              />
            </div>
          ) : primaryApproval.questions && primaryApproval.questions.length > 0 ? (
            <div className="mx-auto flex w-full max-w-[48rem] flex-col gap-2">
              <div className="flex items-center justify-between text-[12.5px] text-ink-3">
                <span className="font-semibold">{approvals.length} pendiente{approvals.length === 1 ? "" : "s"}</span>
                <span className="truncate pl-2 text-ink-3">{primaryApproval.summary}</span>
              </div>
              <ApprovalCard
                questions={primaryApproval.questions}
                onSubmitted={(answers, customAnswers) => {
                  void submitApprovalAnswer(answers, customAnswers);
                }}
              />
            </div>
          ) : (
            <p className="mx-auto w-full max-w-[48rem] text-[13.5px] text-ink">
              {approvals.length} pendiente{approvals.length === 1 ? "" : "s"}: {primaryApproval.summary}
            </p>
          )}
        </div>
      )}
      {todos.length > 0 && (
        <div className="shrink-0 border-b border-line bg-canvas px-3 py-2.5 sm:px-6 md:hidden">
          <div className="mx-auto w-full max-w-[48rem]">
            <TodoTasks tasks={todos} />
          </div>
        </div>
      )}
      <div
        ref={msgsRef}
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-3 py-3 sm:px-6"
        style={{ paddingBottom: keyboardHeight }}
      >
        <div ref={contentRef} className="mx-auto flex w-full max-w-[48rem] flex-col gap-3">
        {error !== "" && (
          <p role="status" className="text-center text-[12px] text-ink-3">
            {error}
          </p>
        )}
        {renderedEntries.map((entry) =>
          entry.role === "user" ? (
            <div key={entry.id} className="flex min-w-0 justify-end pl-12">
              <div className="w-fit min-w-0 max-w-[min(80%,40rem)] rounded-[14px] bg-field px-4 py-2.5 text-[17px] text-ink">
                {entry.images && entry.images.length > 0 && (
                  <div className="mb-1.5 flex flex-row flex-wrap gap-1.5">
                    {entry.images.map((image, index) => (
                      <button
                        key={index}
                        type="button"
                        onClick={() => setPreviewImage(image)}
                        aria-label={`Ver imagen adjunta ${index + 1}`}
                        className="overflow-hidden rounded-[6px] border border-line transition-opacity hover:opacity-85"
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
            <div key={entry.id} className="flex min-w-0 max-w-full justify-start">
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
            <div
              key={entry.id}
              className="min-w-0 max-w-full px-6 text-center text-[12px] leading-[1.4] text-ink-3"
            >
              <MarkdownText text={entry.text} small />
            </div>
          ) : (
            <div key={entry.id} className="flex min-w-0 max-w-full flex-col gap-1 pr-8">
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
                <ToolChips steps={entry.tools.map(toolToStep)} onPreviewImage={(image) => setPreviewImage(image)} />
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
          )
        )}
        {echoes.map((echo) => (
          <div key={echo.id} className="flex min-w-0 justify-end pl-12">
            <div className="w-fit min-w-0 max-w-[min(80%,40rem)] rounded-[14px] bg-field px-4 py-2.5 text-[17px] text-ink">
              <MarkdownText text={echo.text} />
            </div>
          </div>
        ))}
        {isWorking && <WorkIndicator label={working} />}
        </div>
      </div>

      <div
        className="shrink-0 bg-canvas px-3 pb-2 pt-2 sm:px-6"
        style={{
          // Con el teclado abierto el inset del home indicator es espacio muerto
          // encima de él: se anula, como documenta la guía de teclado de iOS.
          paddingBottom: keyboardHeight > 0 ? "0.5rem" : "max(0.5rem, env(safe-area-inset-bottom))",
          transform: keyboardHeight > 0 ? `translateY(-${keyboardHeight}px)` : "none"
        }}
      >
        {!isReachable && (
          <p role="status" className="mx-auto w-full max-w-[48rem] px-1 pb-1 text-[14px] text-ink-3">
            {disabledReason}
          </p>
        )}
        {(stopState === "stopped" || stopState === "failed") && (
          <p role="status" className="mx-auto w-full max-w-[48rem] px-1 pb-1 text-[14px] text-ink-3">
            {stopState === "stopped" && "detenido — le pedí a la sesión que pare"}
            {stopState === "failed" && "no se pudo detener (esa sesión no tiene canal de control abierto)"}
          </p>
        )}
        {(modelState === "switched" || modelState === "failed") && (
          <p role="status" className="mx-auto w-full max-w-[48rem] px-1 pb-1 text-[14px] text-ink-3">
            {modelState === "switched" && "modelo cambiado en esta sesión"}
            {modelState === "failed" && "no se pudo cambiar el modelo (esa sesión no tiene canal de control abierto)"}
          </p>
        )}
        {commandNotice !== null && (
          <p role="status" className="mx-auto w-full max-w-[48rem] px-1 pb-1 text-[14px] text-ink-3">
            {commandNotice}
          </p>
        )}
        {(sendState.kind === "sent" || sendState.kind === "closed" || sendState.kind === "failed") && (
          <p className="mx-auto w-full max-w-[48rem] px-1 pb-1 text-[14px] text-ink-3">
            {sendState.kind === "sent" && "enviado — llega como turno nuevo"}
            {sendState.kind === "closed" && "esa sesión ya no está abierta"}
            {sendState.kind === "failed" && `no se pudo enviar (${sendState.status})`}
          </p>
        )}
        <div className={`relative isolate mx-auto flex w-full max-w-[48rem] flex-col border border-line bg-surface shadow-card transition-[border-color,border-radius] duration-150 focus-within:border-line-strong ${draft.includes("\n") || draft.length > 80 ? "gap-2 rounded-[24px] p-2" : "rounded-full px-2 py-1.5"}`}>
          <div className="flex items-center gap-1.5">
          <textarea
            ref={draftRef}
            value={draft}
            rows={1}
            disabled={!isReachable}
            onMouseDown={(event) => {
              if (!isReachable) return;
              triggerPreLift();
              event.currentTarget.focus({ preventScroll: true });
              event.preventDefault();
            }}
            placeholder="Escribe un mensaje…"
            aria-label={!isReachable ? disabledReason : "Mensaje para la sesión"}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                if (isReachable) void send();
              }
            }}
            className="order-2 max-h-32 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[16px] leading-[1.4] text-ink outline-none placeholder:text-ink-3 disabled:opacity-50"
          />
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
          <div className="relative order-1 shrink-0">
            <button
              type="button"
              aria-label="Adjuntar imagen"
              aria-expanded={plusOpen}
              disabled={!isReachable}
              onMouseDown={() => {
                if (isReachable) triggerPreLift();
              }}
              onClick={() => {
                setPlusOpen((open) => !open);
                setCommandsOpen(false);
                setSourcesOpen(false);
              }}
              className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-150 hover:bg-hover hover:text-ink enabled:active:bg-inset disabled:opacity-40"
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            {plusOpen && (
              <div className="absolute left-0 bottom-full z-20 mb-2 w-64 rounded-[10px] bg-surface p-1 shadow-raised">
                <button
                  type="button"
                  onClick={() => {
                    setPlusOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="flex h-10 w-full items-center gap-2.5 rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
                  Adjuntar imagen
                </button>
                <button
                  type="button"
                  aria-label="Fuentes @"
                  onClick={() => {
                    setPlusOpen(false);
                    setFilesPath("");
                    setSourcesOpen(true);
                  }}
                  className="flex h-10 w-full items-center gap-2.5 rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover"
                >
                  <span className="flex size-4 items-center justify-center text-[15px] text-ink-2" aria-hidden="true">@</span>
                  Fuentes de la sesión
                </button>
                <button
                  type="button"
                  aria-label="Comandos /"
                  onClick={() => {
                    setPlusOpen(false);
                    setCommandsOpen(true);
                  }}
                  className="flex h-10 w-full items-center gap-2.5 rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover"
                >
                  <span className="flex size-4 items-center justify-center text-[15px] text-ink-2" aria-hidden="true">/</span>
                  Comandos
                </button>
              </div>
            )}
          </div>
          <div className="relative shrink-0">
            <button
              type="button"
              aria-label="Comandos /"
              aria-expanded={commandsOpen}
              disabled={!isReachable}
              onMouseDown={() => {
                if (isReachable) triggerPreLift();
              }}
              onClick={() => setCommandsOpen((open) => !open)}
              className="hidden"
            >
              <span aria-hidden="true" className="text-[15px]">/</span>
            </button>
            {commandsOpen && (
              <div className="absolute right-0 bottom-full z-10 mb-2 max-h-96 w-80 overflow-y-auto rounded-[10px] bg-surface p-1 shadow-raised">
                <p className="px-2 pt-1 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Acciones</p>
                <button
                  type="button"
                  disabled={!canStop}
                  onClick={() => {
                    setCommandsOpen(false);
                    void stopSession();
                  }}
                  className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink-2 hover:bg-hover enabled:active:bg-inset disabled:opacity-40"
                >
                  /stop — detener el turno
                </button>
                <button
                  type="button"
                  disabled={!(models?.length)}
                  onClick={() => {
                    setCommandsOpen(false);
                    setModelMenuOpen(true);
                  }}
                  className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink-2 hover:bg-hover enabled:active:bg-inset disabled:opacity-40"
                >
                  /model — cambiar de modelo
                </button>
                <button
                  type="button"
                  onClick={() => void compactSession()}
                  className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink-2 hover:bg-hover enabled:active:bg-inset"
                >
                  /compact — compactar el contexto
                </button>
                <button
                  type="button"
                  onClick={() => void reloadSession()}
                  className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink-2 hover:bg-hover enabled:active:bg-inset"
                >
                  /reload — recargar la sesión
                </button>
                <p className="px-2 pt-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Comandos de esta sesión</p>
                {(commands ?? []).length === 0 ? (
                  <p className="px-2 py-1 text-[13px] text-ink-3">esta sesión no publicó comandos</p>
                ) : (
                  (commands ?? []).map((command) => (
                    <button
                      key={command.name}
                      type="button"
                      onClick={() => {
                        setDraft((previous) => appendTranscript(previous, `/${command.name}`));
                        setCommandsOpen(false);
                      }}
                      className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover enabled:active:bg-inset"
                    >
                      /{command.name}
                      {command.description ? <span className="text-ink-3"> — {command.description}</span> : null}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          <div className="relative shrink-0">
            <button
              type="button"
              aria-label="Fuentes @"
              aria-expanded={sourcesOpen}
              disabled={!isReachable}
              onMouseDown={() => {
                if (isReachable) triggerPreLift();
              }}
              onClick={() => {
                setFilesPath("");
                setSourcesOpen((open) => !open);
              }}
              className="hidden"
            >
              <span aria-hidden="true" className="text-[15px]">@</span>
            </button>
            {sourcesOpen && (
              <div className="absolute right-0 bottom-full z-10 mb-2 max-h-96 w-80 overflow-y-auto rounded-[10px] bg-surface p-1 shadow-raised">
                <p className="px-2 pt-1 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Sesiones abiertas</p>
                {(peerSessions ?? []).length === 0 ? (
                  <p className="px-2 py-1 text-[13px] text-ink-3">sin otras sesiones alcanzables</p>
                ) : (
                  (peerSessions ?? []).map((peer) => (
                    <button
                      key={peer.sessionId}
                      type="button"
                      onClick={() => {
                        setDraft((previous) => appendTranscript(previous, `@${peer.name}`));
                        setSourcesOpen(false);
                      }}
                      className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover enabled:active:bg-inset"
                    >
                      @{peer.name}
                    </button>
                  ))
                )}
                <p className="px-2 pt-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">
                  Archivos{filesPath ? ` · ${filesPath}` : ""}
                </p>
                {filesPath && (
                  <button
                    type="button"
                    onClick={() => setFilesPath(filesPath.split("/").slice(0, -1).join("/"))}
                    className="block h-10 w-full rounded-[6px] px-2.5 text-left text-[14px] text-ink-2 hover:bg-hover enabled:active:bg-inset"
                  >
                    ← arriba
                  </button>
                )}
                {filesError ? (
                  <p className="px-2 py-1 text-[13px] text-ink-3">no se pudieron listar los archivos de esta sesión</p>
                ) : (
                  fileEntries.map((entry) =>
                    entry.type === "dir" ? (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => setFilesPath(entry.path)}
                        className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover enabled:active:bg-inset"
                      >
                        {entry.name}/
                      </button>
                    ) : (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => {
                          setDraft((previous) => appendTranscript(previous, `@${entry.path}`));
                          setSourcesOpen(false);
                        }}
                        className="block h-10 w-full truncate rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover enabled:active:bg-inset"
                      >
                        {entry.name}
                      </button>
                    )
                  )
                )}
              </div>
            )}
          </div>
          {(models?.length ?? 0) > 0 && (
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="Cambiar modelo"
                aria-expanded={modelMenuOpen}
                disabled={!isReachable}
                onMouseDown={() => {
                  if (isReachable) triggerPreLift();
                }}
                onClick={() => setModelMenuOpen((open) => !open)}
                className="order-3 flex h-8 max-w-40 shrink-0 items-center gap-1 rounded-[8px] px-1.5 text-[14px] font-medium text-ink-2 transition-colors duration-150 hover:bg-hover hover:text-ink disabled:opacity-40"
              >
                <span className="truncate">{model ?? "modelo"}</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
              {modelMenuOpen && (
                <div className="absolute right-0 bottom-full z-10 mb-2 max-h-72 w-72 overflow-y-auto rounded-[10px] bg-surface p-1 shadow-raised">
                  {(models ?? []).map((candidate) => {
                    const isCurrent = candidate.provider === provider && candidate.id === model;
                    return (
                      <button
                        key={`${candidate.provider}/${candidate.id}`}
                        type="button"
                        disabled={modelState === "switching"}
                        onClick={() => void switchModel(candidate)}
                        className="flex h-10 w-full items-center justify-between gap-2 rounded-[6px] px-2.5 text-left text-[14px] text-ink hover:bg-hover enabled:active:bg-inset disabled:opacity-40"
                      >
                        <span className="min-w-0">
                          <span className="block truncate">{candidate.name ?? candidate.id}</span>
                          <span className="block truncate text-[11px] text-ink-3">
                            {candidate.provider}/{candidate.id}
                          </span>
                        </span>
                        {isCurrent && (
                          <span aria-label="modelo actual" className="shrink-0 text-ink-3">✓</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {dictationCtor !== null && (
            <button
              type="button"
              aria-label={dictating ? "Detener dictado" : "Dictar"}
              aria-pressed={dictating}
              disabled={!isReachable}
              onMouseDown={() => {
                if (isReachable) triggerPreLift();
              }}
              onClick={toggleDictation}
              className={`order-6 flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150 enabled:active:bg-inset disabled:opacity-40 ${dictating ? "bg-accent-tint text-accent-ink" : "text-ink-3 hover:bg-hover hover:text-ink"}`}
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
                <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <path d="M12 19v3" />
              </svg>
            </button>
          )}
          {canStop && (
            <button
              type="button"
              aria-label="Detener"
              disabled={stopState === "stopping"}
              onMouseDown={() => {
                if (isReachable) triggerPreLift();
              }}
              onClick={() => void stopSession()}
              className="order-7 flex size-8 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-150 hover:bg-hover hover:text-ink enabled:active:bg-inset disabled:opacity-40"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </button>
          )}
          <button
            type="button"
            aria-label="Enviar"
            disabled={!isReachable || draft.trim().length === 0 || sendState.kind === "sending"}
            onMouseDown={() => {
              if (isReachable) triggerPreLift();
            }}
            onClick={() => {
              if (isReachable) void send();
            }}
            className="order-8 flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150 enabled:active:bg-inset disabled:opacity-40"
            style={{
              background: isReachable && draft.trim().length > 0 && sendState.kind !== "sending" ? "var(--ink)" : "var(--line-strong)",
              color: isReachable && draft.trim().length > 0 && sendState.kind !== "sending" ? "var(--surface)" : "var(--ink-2)"
            }}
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
              <path d="M12 19V5" />
              <path d="M5 12l7-7 7 7" />
            </svg>
          </button>
          </div>
        </div>
      </div>
      </div>
      {todos.length > 0 && (
        <aside className="hidden w-80 shrink-0 flex-col border-l border-line bg-canvas md:flex">
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <TodoTasks tasks={todos} />
          </div>
        </aside>
      )}
      {previewImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Imagen adjunta"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setPreviewImage(null)}
        >
          <button
            type="button"
            aria-label="Cerrar imagen"
            onClick={() => setPreviewImage(null)}
            className="absolute right-4 top-4 flex size-10 items-center justify-center rounded-full bg-black/60 text-white"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
          <img
            src={`data:${previewImage.mediaType};base64,${previewImage.data}`}
            alt="Imagen adjunta"
            className="max-h-[90vh] max-w-[95vw] rounded-[8px] object-contain shadow-overlay"
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
