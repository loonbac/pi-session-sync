import { basename, join } from "node:path";
import { homedir } from "node:os";
import { resolveSyncConfig } from "../shared/config.js";
import {
  readLatestThinkingLevel,
  readThreadEntries,
  readTodoState,
  readTranscriptUserPrompts
} from "../shared/thread.js";
import { deriveSessionTitle, titleLooksAutoDerived } from "../shared/session-title.js";
import {
  collectSessionCommands,
  collectSessionModels,
  SessionState,
  type CommandLikeView,
  type ModelLikeView
} from "./state.js";
import { getJson, postJson, publishSession, retireSession, syncAuthHeaders, syncBaseUrl } from "./transport.js";
import { startControlServer, type ControlServer } from "./control-server.js";
import { startInboxClient, type InboxClient } from "./inbox-client.js";
import {
  autoAnswerRecommendationsForChoice,
  autoAnswerRecommendationsForQuestions,
  createAskTools,
  type AskChoiceParams,
  type AskQuestionData,
  type AskToolDefinition
} from "./ask-wrapper.js";
import { createPeerTools } from "./peer-tools.js";
import { THINKING_LEVELS, type ApprovalQuestionPayload, ControlCommand, SessionAggregate, SessionApproval } from "../shared/types.js";

/** The channels this session's own blockers arrive on. Payload is `{ active: boolean }`. */
const BLOCKED_CHANNELS: Record<string, SessionApproval["kind"]> = {
  "gentle-pi:ask-user-question:blocked": "question",
  "gentle-pi:ask-user-choice:blocked": "choice"
};

const IGNORED_TYPE_PATTERN = /function|tool|call|input_json|arguments/i;

interface SessionManagerView {
  getSessionId(): string;
  getSessionName?(): string | undefined;
}

interface ExtensionContextView {
  cwd: string;
  model?: { provider: string; id: string };
  scopedModels?: readonly { model: ModelLikeView }[];
  modelRegistry?: {
    getAll?: () => readonly ModelLikeView[];
    find?: (provider: string, modelId: string) => ModelLikeView | undefined;
  };
  sessionManager: SessionManagerView;
  abort?: () => void | Promise<void>;
  compact?: () => void;
  reload?: () => Promise<void>;
  getCommands?: () => readonly CommandLikeView[];
  hasUI?: boolean;
  mode?: string;
  ui?: {
    confirm?: (
      title: string,
      message?: string,
      options?: { timeout?: number; signal?: AbortSignal; blockedKind?: string }
    ) => Promise<boolean>;
    select?: (
      title: string,
      options: string[],
      options2?: { timeout?: number; signal?: AbortSignal }
    ) => Promise<string | undefined>;
    input?: (
      title: string,
      placeholder?: string,
      options?: { timeout?: number; signal?: AbortSignal }
    ) => Promise<string | undefined>;
    custom?: <T>(
      factory: (tui: unknown, theme: unknown, keybindings: unknown, done: (result: T) => void) => unknown,
      options?: { blocked?: { kind?: string; message?: string }; [key: string]: unknown }
    ) => Promise<T>;
  };
}

interface PiHost {
  registerTool?: (tool: AskToolDefinition) => void;
  getCommands?: () => readonly CommandLikeView[];
  getAllTools?: () => Array<{ name: string; sourceInfo?: { path?: string } }>;
  setModel?: (model: ModelLikeView) => Promise<boolean>;
  getThinkingLevel?: () => string;
  setThinkingLevel?: (level: string) => void;
  setSessionName?: (name: string) => void;
  sendUserMessage?: (
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>,
    options?: { deliverAs?: "steer" | "followUp" }
  ) => Promise<void> | void;
  on(event: string, handler: (event: unknown, ctx: ExtensionContextView) => unknown): void;
  events: {
    on(channel: string, handler: (data: unknown) => void): () => void;
    emit?: (channel: string, data: unknown) => void;
  };
}

function extractBeforeAgentStartText(event: unknown): string {
  if (!isRecord(event)) return "";
  if (typeof event.prompt === "string" && event.prompt.trim().length > 0) {
    return event.prompt;
  }
  if (isRecord(event.message)) {
    if (typeof event.message.content === "string") {
      return event.message.content;
    }
    if (Array.isArray(event.message.content)) {
      return event.message.content
        .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
        .filter(Boolean)
        .join("\n");
    }
  }
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Keys that mark a raw JSON blob as tool-call arguments rather than
 * streamed prose. Kept tight on purpose: a prose JSON example with
 * ordinary keys still flows into the live text.
 */
const TOOL_JSON_KEYS = [
  "mode",
  "urls",
  "function",
  "function_call",
  "arguments",
  "tool_call",
  "toolcall",
  "tool_name",
  "input_json"
];

/** True when the whole string is a JSON object shaped like tool arguments. */
function isToolJsonBlob(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return false;
  }
  if (!isRecord(parsed)) return false;
  return Object.keys(parsed).some((key) => TOOL_JSON_KEYS.includes(key.toLowerCase()));
}

/**
 * Extract live text delta from a raw provider stream event before normalization.
 *
 * Supports Anthropic (content_block_delta text_delta), OpenAI completions
 * (choices delta content), OpenAI responses (response.*.delta), Google (parts text),
 * and Bedrock. Excludes thinking deltas and non-text events.
 */
export function extractTextDelta(data: unknown): string | null {
  // Raw string deltas flow through, unless the whole string is shaped
  // like tool-call arguments (some providers emit them unwrapped).
  if (typeof data === "string") return !data || isToolJsonBlob(data) ? null : data;
  if (!isRecord(data)) return null;

  // Ignore thinking/thoughts
  if (data.thought) return null;
  if (
    typeof data.type === "string" &&
    (data.type === "thinking_delta" || data.type.includes("thinking") || data.type.includes("thought"))
  ) {
    return null;
  }
  if (
    isRecord(data.delta) &&
    typeof data.delta.type === "string" &&
    (data.delta.type === "thinking_delta" ||
      data.delta.type.includes("thinking") ||
      data.delta.type.includes("thought"))
  ) {
    return null;
  }

  // Ignore anything whose event type hints function/tool/call/input_json/arguments
  if (typeof data.type === "string" && IGNORED_TYPE_PATTERN.test(data.type)) {
    return null;
  }
  if (isRecord(data.delta) && typeof data.delta.type === "string" && IGNORED_TYPE_PATTERN.test(data.delta.type)) {
    return null;
  }

  // Anthropic SSE parsed event: content_block_delta with text_delta
  if (data.type === "content_block_delta" && isRecord(data.delta)) {
    if (data.delta.type === "text_delta" && typeof data.delta.text === "string") {
      return data.delta.text || null;
    }
    return null;
  }

  // OpenAI completions chunk: choices[0].delta.content
  if (Array.isArray(data.choices) && data.choices.length > 0 && isRecord(data.choices[0])) {
    const choice = data.choices[0] as Record<string, unknown>;
    if (isRecord(choice.delta) && typeof choice.delta.content === "string") {
      return choice.delta.content || null;
    }
  }

  // OpenAI Responses API: response.output_text.delta or response.text.delta
  if (
    (data.type === "response.output_text.delta" || data.type === "response.text.delta") &&
    typeof data.delta === "string"
  ) {
    return data.delta || null;
  }

  // Bedrock converse stream: contentBlockDelta.delta.text
  if (isRecord(data.contentBlockDelta) && isRecord(data.contentBlockDelta.delta)) {
    const delta = data.contentBlockDelta.delta as Record<string, unknown>;
    if (typeof delta.text === "string") {
      return delta.text || null;
    }
  }

  // Google Generative AI / Vertex: candidates[0].content.parts[...].text
  if (Array.isArray(data.candidates) && data.candidates.length > 0 && isRecord(data.candidates[0])) {
    const candidate = data.candidates[0] as Record<string, unknown>;
    if (isRecord(candidate.content) && Array.isArray(candidate.content.parts)) {
      const parts = candidate.content.parts as unknown[];
      const texts: string[] = [];
      for (const part of parts) {
        if (isRecord(part) && !part.thought && typeof part.text === "string") {
          texts.push(part.text);
        }
      }
      if (texts.length > 0) return texts.join("") || null;
    }
  }

  // Generic fallback: type "text_delta"
  if (data.type === "text_delta" && typeof data.delta === "string") {
    return data.delta || null;
  }
  if (data.type === "text_delta" && typeof data.text === "string") {
    return data.text || null;
  }

  return null;
}

/**
 * Publishes this session's state to the local sync daemon.
 *
 * One extension instance runs inside each session and only ever speaks for its
 * own session: identity on `session_start`, activity as it works, a heartbeat
 * while it stays open but idle, and a retire — never a global clear — when it
 * ends. Pending approvals come from this session's own blocked events, the only
 * ones it can observe, because pending consents live in this process's memory.
 */
type SessionTitleState = "unset" | "fallback" | "agent_titled" | "user_named";

export default function (pi: PiHost): void {
  const state = new SessionState();
  let sessionId = "";
  let lastPublishedKey: string | null = null;
  let catalogRefreshAttempts = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let promptCount = 0;
  let agentActive = false;
  let activeTools = 0;
  let controlServer: ControlServer | null = null;
  let inboxClient: InboxClient | null = null;
  let latestCtx: ExtensionContextView | null = null;
  let titleState: SessionTitleState = "unset";
  let pendingPhoneAnswer: ((text: string) => void) | null = null;
  let pendingConfirm: { id: string; resolve: (granted: boolean) => void } | null = null;
  let pendingSelect: {
    id: string;
    title: string;
    options: readonly string[];
    resolve: (value: string | undefined) => void;
  } | null = null;
  let pendingInput: {
    id: string;
    title: string;
    resolve: (value: string | undefined) => void;
  } | null = null;
  let pendingCustom: {
    id: string;
    resolve: (result: unknown) => void;
  } | null = null;
  let confirmCount = 0;
  let selectCount = 0;
  let inputCount = 0;
  let customCount = 0;
  let confirmBridgeTimer: ReturnType<typeof setInterval> | null = null;
  const patchedUi = new WeakSet<object>();

  const splitPromptTitle = (title: string): { summary: string; message?: string } => {
    const lines = title.split("\n");
    const first = lines.find((line) => line.trim().length > 0)?.trim() ?? title.trim();
    const rest = lines.slice(1).join("\n").trim();
    return rest ? { summary: first, message: rest } : { summary: first };
  };

  const resolveSelectAnswer = (
    text: string,
    title: string,
    options: readonly string[]
  ): string | undefined => {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const prefix = `${title}:`;
    const candidate = trimmed.startsWith(prefix)
      ? trimmed.slice(prefix.length).trim()
      : trimmed;
    const matchOption = (value: string): string | undefined => {
      const exact = options.find((opt) => opt === value);
      if (exact !== undefined) return exact;
      const lower = value.toLowerCase();
      const ci = options.find((opt) => opt.trim().toLowerCase() === lower);
      if (ci !== undefined) return ci;
      if (/^\d+$/.test(value)) {
        const index = Number(value) - 1;
        if (index >= 0 && index < options.length) return options[index];
      }
      return undefined;
    };
    const direct = matchOption(candidate);
    if (direct !== undefined) return direct;
    const colonAt = candidate.lastIndexOf(":");
    if (colonAt >= 0) {
      const tail = candidate.slice(colonAt + 1).trim();
      const fromTail = matchOption(tail);
      if (fromTail !== undefined) return fromTail;
    }
    return undefined;
  };

  const hasRemoteChannel = (): boolean => controlServer !== null || inboxClient !== null;

  const resolveInputAnswer = (text: string, title: string): string => {
    const trimmed = text.trim();
    const prefix = `${title}:`;
    return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length).trim() : trimmed;
  };

  const resolveChoiceCustomResult = (
    text: string,
    question: string,
    options: ReadonlyArray<{ label: string; value: string }>,
    allowCustomResponse: boolean
  ): { value: string; label: string; index: number } | { customResponse: string } | null => {
    const cleaned = resolveInputAnswer(text, question);
    if (!cleaned) return null;
    const exactLabelIdx = options.findIndex((opt) => opt.label === cleaned);
    if (exactLabelIdx !== -1) {
      const opt = options[exactLabelIdx];
      return { value: opt.value, label: opt.label, index: exactLabelIdx + 1 };
    }
    const exactValueIdx = options.findIndex((opt) => opt.value === cleaned);
    if (exactValueIdx !== -1) {
      const opt = options[exactValueIdx];
      return { value: opt.value, label: opt.label, index: exactValueIdx + 1 };
    }
    const lower = cleaned.toLowerCase();
    const ciLabelIdx = options.findIndex((opt) => opt.label.toLowerCase() === lower);
    if (ciLabelIdx !== -1) {
      const opt = options[ciLabelIdx];
      return { value: opt.value, label: opt.label, index: ciLabelIdx + 1 };
    }
    if (/^\d+$/.test(cleaned)) {
      const idx = Number.parseInt(cleaned, 10) - 1;
      if (idx >= 0 && idx < options.length) {
        const opt = options[idx];
        return { value: opt.value, label: opt.label, index: idx + 1 };
      }
    }
    if (!allowCustomResponse) return null;
    return { customResponse: cleaned };
  };

  const resolveQuestionCustomResult = (
    text: string,
    items: ReadonlyArray<{
      question: string;
      multiSelect: boolean;
      options: ReadonlyArray<{ label: string; preview?: string }>;
    }>
  ): {
    cancelled: false;
    answers: Array<{
      questionIndex: number;
      question: string;
      kind: "option" | "custom" | "multi";
      answer: string | null;
      selected?: string[];
      preview?: string;
    }>;
  } => {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const answers = items.map((item, questionIndex) => {
      const prefix = `${item.question}:`;
      const prefixed = lines.find((line) => line.startsWith(prefix));
      const rawValue =
        prefixed !== undefined
          ? prefixed.slice(prefix.length).trim()
          : items.length === 1
            ? resolveInputAnswer(text, item.question)
            : (lines[questionIndex] ?? "");
      if (item.multiSelect) {
        const parts = rawValue
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean);
        const selected = parts.map((part) => {
          const matched = item.options.find(
            (opt) => opt.label === part || opt.label.toLowerCase() === part.toLowerCase()
          );
          return matched ? matched.label : part;
        });
        return {
          questionIndex,
          question: item.question,
          kind: "multi" as const,
          answer: selected.join(", "),
          selected
        };
      }
      const matched = item.options.find(
        (opt) => opt.label === rawValue || opt.label.toLowerCase() === rawValue.toLowerCase()
      );
      if (matched) {
        return {
          questionIndex,
          question: item.question,
          kind: "option" as const,
          answer: matched.label,
          ...(matched.preview ? { preview: matched.preview } : {})
        };
      }
      return {
        questionIndex,
        question: item.question,
        kind: "custom" as const,
        answer: rawValue
      };
    });
    return { cancelled: false, answers };
  };

  // T7 wrapper: mismas definiciones ask_* que gentle-pi. En el registro de
  // tools de Pi gana la última extensión cargada, así que esto gobierna solo
  // cuando pi-session-sync carga después; si no, quedan las originales y el
  // teléfono conserva el borrador como vía de respuesta. Sin registerTool
  // (hosts viejos) no se registra nada.
  const askTools = createAskTools({
        emitBlocked: (toolName, active) => {
          try {
            pi.events?.emit?.(
              toolName === "ask_user_choice"
                ? "gentle-pi:ask-user-choice:blocked"
                : "gentle-pi:ask-user-question:blocked",
              { active }
            );
          } catch {}
        },
        hasPhoneChannel: hasRemoteChannel,
        waitForPhoneAnswer: () =>
          new Promise<string>((resolve) => {
            pendingPhoneAnswer = resolve;
          })
  });
  // OJO: no registrar acá. Pi rechaza la segunda definición de una tool con
  // error de conflicto y la extensión que pierde ni siquiera carga: como
  // gentle-pi carga después que pi-session-sync en el settings real, sus
  // ask_* fallaban al cargar en toda sesión nueva (verificado en vivo).
  // El registro ocurre en session_start y solo si no hay definición vigente
  // (gentle-pi ausente): con gentle-pi presente mandan sus tools intactas.
  void askTools;

  const STREAM_DEBOUNCE_MS = 120;
  const streamQueue: unknown[] = [];
  let accumulatedLiveText = "";
  let providerStreamSeenInTurn = false;
  let streamDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  const flushLivePartial = (): void => {
    if (!accumulatedLiveText) return;
    state.setLivePartial({
      text: accumulatedLiveText,
      updatedAtMs: Date.now()
    });
    void publishCurrent({ force: true });
  };

  const scheduleStreamDebounce = (): void => {
    if (streamDebounceTimer) return;
    streamDebounceTimer = setTimeout(() => {
      streamDebounceTimer = null;
      flushLivePartial();
    }, STREAM_DEBOUNCE_MS);
    streamDebounceTimer.unref?.();
  };

  const processStreamQueue = (): void => {
    let hadText = false;
    while (streamQueue.length > 0) {
      const raw = streamQueue.shift();
      const delta = extractTextDelta(raw);
      if (delta) {
        accumulatedLiveText += delta;
        hadText = true;
      }
    }
    if (hadText) {
      scheduleStreamDebounce();
    }
  };

  const publishCurrent = async (options: { force?: boolean } = {}): Promise<void> => {
    const liveName = latestCtx?.sessionManager.getSessionName?.()?.trim();
    if (liveName && liveName.toLowerCase() !== "unnamed" && sessionId && liveName !== state.view().name) {
      // A live name that diverged from what we published came from the user
      // (/name): from here on the agent title tool must not override it.
      titleState = "user_named";
      state.update({ name: liveName });
    }
    // En algunos hosts getAllTools/scopedModels no están disponibles en el
    // instante de session_start: se reintentan en los primeros publishes
    // (tope 20) hasta que el diagnóstico y el catálogo queden resueltos.
    if (catalogRefreshAttempts < 20) {
      catalogRefreshAttempts += 1;
      try {
        const current = state.view();
        if (current.askWrapper === undefined) {
          const effective = pi.getAllTools?.().find((tool) => tool.name === "ask_user_choice");
          if (effective) {
            state.update({
              askWrapper: (effective.sourceInfo?.path ?? "").includes("pi-session-sync")
            });
          }
        }
        if (current.models === undefined && latestCtx) {
          const models = collectSessionModels(latestCtx);
          if (models) state.update({ models });
        }
      } catch {}
    }
    const payload = state.view();
    const key = JSON.stringify(payload);
    if (key === lastPublishedKey && !options.force) return;
    lastPublishedKey = key;
    try {
      await publishSession(payload);
    } catch {
      // The daemon may be down; the next publish or heartbeat retries.
    }
  };

  const startHeartbeat = (): void => {
    if (heartbeatTimer) return;
    const intervalMs = resolveSyncConfig().heartbeatMs;
    if (intervalMs <= 0) return;
    heartbeatTimer = setInterval(() => {
      void publishCurrent({ force: true });
    }, intervalMs);
    heartbeatTimer.unref?.();
  };

  const stopHeartbeat = (): void => {
    if (!heartbeatTimer) return;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  };

  /**
   * Bridge ctx.ui.confirm, ctx.ui.select, and ctx.ui.input to the phone: Pi
   * shares one UI context across extensions, so wrapping all three lets prompts
   * from other extensions (gentle-pi's gitPush/guard selectors, pi-night-shift's
   * delivery guard, etc.) be answered from the web while the terminal prompt
   * stays available. Whichever answers first wins.
   */
  const installConfirmBridge = (ctx: ExtensionContextView | null): void => {
    const ui = ctx?.ui;
    if (!ui || patchedUi.has(ui)) return;
    if (
      typeof ui.confirm !== "function" &&
      typeof ui.select !== "function" &&
      typeof ui.input !== "function" &&
      typeof ui.custom !== "function"
    ) {
      return;
    }
    patchedUi.add(ui);

    if (typeof ui.confirm === "function") {
      const originalConfirm = ui.confirm.bind(ui);
      ui.confirm = async (title, message, options) => {
        if (!hasRemoteChannel()) return originalConfirm(title, message, options);
        const id = `confirm:${++confirmCount}`;
        const current = state.view().approvals.filter((approval) => approval.kind !== "confirm");
        current.push({
          id,
          kind: "confirm",
          summary: title,
          ...(typeof message === "string" ? { message } : {}),
          askedAt: Date.now()
        });
        state.setApprovals(current);
        void publishCurrent({ force: true });

        const abort = new AbortController();
        const fromWeb = new Promise<boolean>((resolve) => {
          pendingConfirm = { id, resolve };
        });
        const fromTerminal = originalConfirm(title, message, { ...(options ?? {}), signal: abort.signal })
          .then((value) => Boolean(value))
          .catch(() => false);
        let granted = false;
        try {
          granted = await Promise.race([fromWeb, fromTerminal]);
        } catch {
          granted = false;
        }
        abort.abort();
        if (pendingConfirm?.id === id) pendingConfirm = null;
        state.setApprovals(state.view().approvals.filter((approval) => approval.id !== id));
        void publishCurrent({ force: true });
        return granted;
      };
    }

    if (typeof ui.select === "function") {
      const originalSelect = ui.select.bind(ui);
      ui.select = async (title, options, dialogOptions) => {
        if (!hasRemoteChannel() || pendingPhoneAnswer) return originalSelect(title, options, dialogOptions);
        const id = `select:${++selectCount}`;
        const { summary, message } = splitPromptTitle(title);
        const current = state.view().approvals.filter((approval) => approval.kind !== "select");
        current.push({
          id,
          kind: "select",
          summary,
          ...(message ? { message } : {}),
          askedAt: Date.now(),
          questions: [{ q: title, type: "radio", options: [...options] }]
        });
        state.setApprovals(current);
        void publishCurrent({ force: true });

        const abort = new AbortController();
        const callerSignal = dialogOptions?.signal;
        const onCallerAbort = (): void => {
          abort.abort();
          if (pendingSelect?.id === id) {
            const pending = pendingSelect;
            pendingSelect = null;
            pending.resolve(undefined);
          }
        };
        if (callerSignal?.aborted) {
          onCallerAbort();
        } else {
          callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
        }

        const fromWeb = new Promise<string | undefined>((resolve) => {
          pendingSelect = { id, title, options: [...options], resolve };
        });
        const fromTerminal = originalSelect(title, options, {
          ...(dialogOptions ?? {}),
          signal: abort.signal
        }).catch(() => undefined);

        let chosen: string | undefined;
        try {
          chosen = await Promise.race([fromWeb, fromTerminal]);
        } catch {
          chosen = undefined;
        }
        callerSignal?.removeEventListener("abort", onCallerAbort);
        abort.abort();
        if (pendingSelect?.id === id) pendingSelect = null;
        state.setApprovals(state.view().approvals.filter((approval) => approval.id !== id));
        void publishCurrent({ force: true });
        return chosen;
      };
    }

    if (typeof ui.input === "function") {
      const originalInput = ui.input.bind(ui);
      ui.input = async (title, placeholder, dialogOptions) => {
        if (!hasRemoteChannel() || pendingPhoneAnswer) return originalInput(title, placeholder, dialogOptions);
        const id = `input:${++inputCount}`;
        const { summary } = splitPromptTitle(title);
        const current = state.view().approvals.filter((approval) => approval.kind !== "input");
        current.push({
          id,
          kind: "input",
          summary,
          ...(typeof placeholder === "string" && placeholder.length > 0 ? { message: placeholder } : {}),
          askedAt: Date.now(),
          questions: [{ q: title, type: "radio", options: [] }]
        });
        state.setApprovals(current);
        void publishCurrent({ force: true });

        const abort = new AbortController();
        const callerSignal = dialogOptions?.signal;
        const onCallerAbort = (): void => {
          abort.abort();
          if (pendingInput?.id === id) {
            const pending = pendingInput;
            pendingInput = null;
            pending.resolve(undefined);
          }
        };
        if (callerSignal?.aborted) {
          onCallerAbort();
        } else {
          callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
        }

        const fromWeb = new Promise<string | undefined>((resolve) => {
          pendingInput = { id, title, resolve };
        });
        const fromTerminal = originalInput(title, placeholder, {
          ...(dialogOptions ?? {}),
          signal: abort.signal
        }).catch(() => undefined);

        let answer: string | undefined;
        try {
          answer = await Promise.race([fromWeb, fromTerminal]);
        } catch {
          answer = undefined;
        }
        callerSignal?.removeEventListener("abort", onCallerAbort);
        abort.abort();
        if (pendingInput?.id === id) pendingInput = null;
        state.setApprovals(state.view().approvals.filter((approval) => approval.id !== id));
        void publishCurrent({ force: true });
        return answer;
      };
    }

    if (typeof ui.custom === "function") {
      const originalCustom = ui.custom.bind(ui);
      ui.custom = async <T,>(
        factory: (tui: unknown, theme: unknown, keybindings: unknown, done: (result: T) => void) => unknown,
        customOptions?: { blocked?: { kind?: string; message?: string }; [key: string]: unknown }
      ): Promise<T> => {
        const isQuestionPrompt =
          customOptions?.blocked?.kind === "question" || pendingToolQuestion !== null;
        if (!hasRemoteChannel() || !isQuestionPrompt) {
          return originalCustom<T>(factory, customOptions);
        }
        const id = `custom:${++customCount}`;
        return originalCustom<T>((tui, theme, keybindings, done) => {
          let settled = false;
          const finish = (result: unknown) => {
            if (settled) return;
            settled = true;
            if (pendingCustom?.id === id) pendingCustom = null;
            done(result as T);
          };
          pendingCustom = { id, resolve: finish };
          return factory(tui, theme, keybindings, finish as (result: T) => void);
        }, customOptions).finally(() => {
          if (pendingCustom?.id === id) pendingCustom = null;
        });
      };
    }
  };

  pi.on("session_start", async (_event: unknown, ctx: ExtensionContextView) => {
    latestCtx = ctx;
    installConfirmBridge(ctx);
    if (!confirmBridgeTimer) {
      // Pi can replace the shared UI context after session_start (bindings
      // refresh); keep the confirm bridge on whichever object ctx.ui returns.
      confirmBridgeTimer = setInterval(() => {
        if (latestCtx) installConfirmBridge(latestCtx);
      }, 250);
      confirmBridgeTimer.unref?.();
    }
    if (streamDebounceTimer) {
      clearTimeout(streamDebounceTimer);
      streamDebounceTimer = null;
    }
    streamQueue.length = 0;
    accumulatedLiveText = "";
    sessionId = ctx.sessionManager.getSessionId();

    if (controlServer) {
      controlServer.stop();
      controlServer = null;
    }
    if (inboxClient) {
      inboxClient.stop();
      inboxClient = null;
    }

    const handleControlCommand = async (
      command: ControlCommand,
      model?: { provider: string; id: string },
      image?: { mediaType: string; data: string; text?: string },
      text?: string,
      thinkingLevel?: string
    ): Promise<boolean | { ok: false; error: string }> => {
      if (command === "abort") {
        if (pendingConfirm) {
          const pending = pendingConfirm;
          pendingConfirm = null;
          pending.resolve(false);
        }
        if (pendingSelect) {
          const pending = pendingSelect;
          pendingSelect = null;
          pending.resolve(undefined);
        }
        if (pendingInput) {
          const pending = pendingInput;
          pendingInput = null;
          pending.resolve(undefined);
        }
        if (pendingCustom) {
          const pending = pendingCustom;
          pendingCustom = null;
          pending.resolve(undefined);
        }
        if (pendingPhoneAnswer) {
          const resolve = pendingPhoneAnswer;
          pendingPhoneAnswer = null;
          resolve("");
        }
        if (typeof latestCtx?.abort === "function") {
          await latestCtx.abort();
          return true;
        }
        return { ok: false, error: "no_abort_handler" };
      }
      if (command === "set-model") {
        if (!model) return { ok: false, error: "invalid_frame" };
        const ctx = latestCtx;
        const resolved =
          ctx?.scopedModels?.find(
            (entry) => entry.model.provider === model.provider && entry.model.id === model.id
          )?.model ??
          ctx?.modelRegistry?.find?.(model.provider, model.id) ??
          ctx?.modelRegistry?.getAll?.().find(
            (candidate) => candidate.provider === model.provider && candidate.id === model.id
          );
        if (!resolved) return { ok: false, error: "model_not_found" };
        if (typeof pi.setModel !== "function") {
          return { ok: false, error: "no_setmodel_handler" };
        }
        const applied = await pi.setModel(resolved);
        if (!applied) return { ok: false, error: "model_unavailable" };
        state.update({ provider: model.provider, model: model.id });
        void publishCurrent({ force: true });
        return true;
      }
      if (command === "set-thinking-level") {
        if (!thinkingLevel || !(THINKING_LEVELS as readonly string[]).includes(thinkingLevel)) {
          return { ok: false, error: "invalid_frame" };
        }
        if (typeof pi.setThinkingLevel !== "function") {
          return { ok: false, error: "no_thinking_handler" };
        }
        pi.setThinkingLevel(thinkingLevel);
        state.update({ thinkingLevel });
        void publishCurrent({ force: true });
        return true;
      }
      if (command === "send-image") {
        if (!image) return { ok: false, error: "invalid_frame" };
        if (typeof pi.sendUserMessage !== "function") {
          return { ok: false, error: "no_send_handler" };
        }
        const caption =
          typeof image.text === "string" && image.text.trim().length > 0
            ? image.text
            : "Imagen adjunta desde el teléfono";
        await pi.sendUserMessage(
          [
            { type: "text", text: caption },
            { type: "image", data: image.data, mimeType: image.mediaType }
          ],
          { deliverAs: "followUp" }
        );
        return true;
      }
      if (command === "send") {
        if (!text) return { ok: false, error: "invalid_frame" };
        if (typeof pi.sendUserMessage !== "function") {
          return { ok: false, error: "no_send_handler" };
        }
        tryAutoName(text);
        await pi.sendUserMessage([{ type: "text", text }], { deliverAs: "followUp" });
        return true;
      }
      if (command === "answer") {
        if (!text) return { ok: false, error: "invalid_frame" };
        if (pendingConfirm) {
          const normalized = text.trim().toLowerCase();
          const granted = ["yes", "y", "si", "sí", "allow", "approve", "aprobar", "permitir"].includes(normalized);
          const pending = pendingConfirm;
          pendingConfirm = null;
          pending.resolve(granted);
          return true;
        }
        if (pendingSelect) {
          const chosen = resolveSelectAnswer(text, pendingSelect.title, pendingSelect.options);
          const pending = pendingSelect;
          pendingSelect = null;
          pending.resolve(chosen);
          return true;
        }
        if (pendingInput) {
          const value = resolveInputAnswer(text, pendingInput.title);
          const pending = pendingInput;
          pendingInput = null;
          pending.resolve(value);
          return true;
        }
        if (pendingCustom && pendingToolQuestion) {
          if (pendingToolQuestion.toolName === "ask_user_choice" && pendingToolQuestion.choiceOptions) {
            const resolved = resolveChoiceCustomResult(
              text,
              pendingToolQuestion.summary,
              pendingToolQuestion.choiceOptions,
              pendingToolQuestion.allowCustomResponse !== false
            );
            if (!resolved) return { ok: false, error: "invalid_choice_answer" };
            const pending = pendingCustom;
            pendingCustom = null;
            pending.resolve(resolved);
            return true;
          }
          if (pendingToolQuestion.toolName === "ask_user_question" && pendingToolQuestion.questionItems) {
            const resolved = resolveQuestionCustomResult(text, pendingToolQuestion.questionItems);
            const pending = pendingCustom;
            pendingCustom = null;
            pending.resolve(resolved);
            return true;
          }
        }
        if (typeof pi.events?.emit !== "function") {
          return { ok: false, error: "no_events_bus" };
        }
        pi.events.emit("gentle-pi:external-answer", { text });
        if (pendingPhoneAnswer) {
          const resolve = pendingPhoneAnswer;
          pendingPhoneAnswer = null;
          resolve(text);
        }
        return true;
      }
      if (command === "compact") {
        if (typeof latestCtx?.compact !== "function") {
          return { ok: false, error: "no_compact_handler" };
        }
        latestCtx.compact();
        return true;
      }
      if (command === "reload") {
        if (typeof latestCtx?.reload !== "function") {
          return { ok: false, error: "no_reload_handler" };
        }
        await latestCtx.reload();
        return true;
      }
      return { ok: false, error: "invalid_frame" };
    };

    try {
      controlServer = await startControlServer({
        sessionId,
        onCommand: handleControlCommand
      });
    } catch {
      // Control server failure must never crash Pi
    }

    const syncConfig = resolveSyncConfig();
    if (syncConfig.inboxEnabled) {
      inboxClient = startInboxClient({
        sessionId,
        baseUrl: syncBaseUrl(),
        authHeaders: syncAuthHeaders,
        onCommand: async (frame) => {
          if (frame.command === "read-thread") {
            const sessionsDir =
              process.env.PI_SYNC_SESSIONS_DIR?.trim() || join(homedir(), ".pi", "agent", "sessions");
            const entries = readThreadEntries(sessionsDir, sessionId, frame.since);
            const todos = readTodoState(sessionsDir, sessionId);
            const thinkingLevel = readLatestThinkingLevel(sessionsDir, sessionId);
            return {
              version: 1,
              kind: "control-result",
              id: frame.id,
              ok: true,
              thread: {
                entries: entries ?? [],
                todos,
                ...(thinkingLevel ? { thinkingLevel } : {})
              }
            };
          }
          const outcome = await handleControlCommand(frame.command, frame.model, frame.image, frame.text, frame.thinkingLevel);
          if (outcome === true) {
            return { version: 1, kind: "control-result", id: frame.id, ok: true };
          }
          return {
            version: 1,
            kind: "control-result",
            id: frame.id,
            ok: false,
            error: typeof outcome === "object" ? outcome.error : "rejected"
          };
        }
      });
    }

    const sessionModels = collectSessionModels(ctx);
    const sessionCommands = collectSessionCommands({
      getCommands: () =>
        typeof ctx.getCommands === "function"
          ? ctx.getCommands()
          : pi.getCommands?.() ?? []
    });
    let askWrapper: boolean | undefined;
    try {
      const effectiveNow = () =>
        pi.getAllTools?.().find((tool) => tool.name === "ask_user_choice");
      if (!effectiveNow() && typeof pi.registerTool === "function") {
        for (const tool of askTools) pi.registerTool(tool);
      }
      const effective = effectiveNow();
      if (effective) {
        askWrapper = (effective.sourceInfo?.path ?? "").includes("pi-session-sync");
      }
    } catch {
      askWrapper = undefined;
    }

    try {
      if (typeof pi.registerTool === "function") {
        const existingNames = new Set((pi.getAllTools?.() ?? []).map((tool) => tool.name));
        const peerTools = createPeerTools({
          getSelf: () => {
            const view = state.view();
            return {
              sessionId: view.sessionId || sessionId,
              name: view.name || sessionId,
              host: view.host || syncConfig.hostLabel
            };
          },
          fetchAggregate: () => getJson<SessionAggregate>("/sessions"),
          sendToHub: (payload) => postJson("/send", payload, 8_000)
        });
        for (const tool of peerTools) {
          if (!existingNames.has(tool.name)) {
            pi.registerTool(tool);
          }
        }
        if (!existingNames.has("set_session_title")) {
          pi.registerTool({
            name: "set_session_title",
            description:
              "Set or update a short title (max 6 words, no trailing ellipsis) summarizing the actual work or topic of this session. Call it during your turn whenever the session still has no real title (only a placeholder), and update it if the main task changes substantially. Do not name a session after a bare greeting, and never override a title the user set manually.",
            parameters: {
              type: "object",
              required: ["title"],
              properties: {
                title: {
                  type: "string",
                  description: "Short session title, at most 6 words."
                }
              },
              additionalProperties: false
            },
            promptGuidelines: [
              "Call set_session_title during your turn with a short title (max 6 words) summarizing the real work once a task is clear (not for bare greetings), and update it if the session's main topic changes substantially, unless the user named the session manually."
            ],
            execute: async (_toolCallId: string, params: Record<string, unknown>) => {
              const rawTitle = typeof params.title === "string" ? params.title : "";
              const title = rawTitle.replace(/\s+/g, " ").replace(/…$/, "").trim().slice(0, 48);
              if (!title) {
                return { content: [{ type: "text" as const, text: "Title must not be empty." }] };
              }
              const liveName = latestCtx?.sessionManager.getSessionName?.()?.trim();
              const userRenamed = Boolean(
                liveName && liveName.toLowerCase() !== "unnamed" && liveName !== state.view().name
              );
              if (titleState === "user_named" || userRenamed) {
                if (userRenamed) titleState = "user_named";
                return {
                  content: [{ type: "text" as const, text: `Ignored: the user already named this session "${liveName ?? title}".` }],
                  details: { ignored: true }
                };
              }
              try {
                pi.setSessionName?.(title);
              } catch {
                // Still publish the title even if the host lacks setSessionName.
              }
              titleState = "agent_titled";
              state.update({ name: title });
              void publishCurrent({ force: true });
              return {
                content: [{ type: "text" as const, text: `Session title set to: ${title}` }],
                details: { title }
              };
            }
          });
        }
      }
    } catch {
      // Peer tool registration must never crash session_start.
    }
    const publishedName = ctx.sessionManager.getSessionName?.()?.trim();
    const hasExplicitName = Boolean(publishedName && publishedName.toLowerCase() !== "unnamed");
    // A stored name matching today's derivation — or a truncation of the
    // first substantive prompt from an older derivation rule — was
    // auto-derived by us in a previous run, not a user choice: the agent may
    // still replace it with a short generated title. Re-derive it now so the
    // legacy long title shortens at restart instead of sticking.
    let derivedFromTranscript: string | null = null;
    let matchedAutoDerived: string | null = null;
    try {
      const sessionsDir =
        process.env.PI_SYNC_SESSIONS_DIR?.trim() || join(homedir(), ".pi", "agent", "sessions");
      const userPrompts = readTranscriptUserPrompts(sessionsDir, sessionId);
      for (const promptText of userPrompts) {
        if (!derivedFromTranscript) {
          const candidate = deriveSessionTitle(promptText);
          if (candidate) derivedFromTranscript = candidate;
        }
        if (hasExplicitName && !matchedAutoDerived && titleLooksAutoDerived(publishedName!, promptText)) {
          matchedAutoDerived = deriveSessionTitle(promptText) ?? publishedName!;
        }
        if (derivedFromTranscript && (!hasExplicitName || matchedAutoDerived)) break;
      }
    } catch {
      // Transcript may not exist yet for fresh sessions.
    }
    const autoStored = hasExplicitName && matchedAutoDerived !== null;
    const initialName: string | null = hasExplicitName
      ? autoStored
        ? matchedAutoDerived
        : publishedName!
      : derivedFromTranscript;
    if (initialName && (!hasExplicitName || (autoStored && initialName !== publishedName))) {
      try {
        pi.setSessionName?.(initialName);
      } catch {
        // ignore
      }
    }
    if (hasExplicitName && !autoStored) {
      titleState = "user_named";
    } else if (initialName) {
      titleState = "fallback";
    } else {
      titleState = "unset";
    }
    const fallbackName = (ctx.cwd ? basename(ctx.cwd) : "") || sessionId;
    const isSubagent = process.env.GENTLE_PI_AGENTS_CHILD === "1";
    const envParentSessionId = process.env.GENTLE_PI_PARENT_SESSION_ID?.trim() || undefined;
    let initialThinkingLevel: string | undefined;
    try {
      const liveThinking = pi.getThinkingLevel?.()?.trim();
      if (liveThinking) {
        initialThinkingLevel = liveThinking;
      } else {
        const sessionsDir =
          process.env.PI_SYNC_SESSIONS_DIR?.trim() || join(homedir(), ".pi", "agent", "sessions");
        initialThinkingLevel = readLatestThinkingLevel(sessionsDir, sessionId);
      }
    } catch {
      // ignore
    }
    state.startSession({
      sessionId,
      name: initialName ?? fallbackName,
      cwd: ctx.cwd,
      provider: ctx.model?.provider ?? "unknown",
      model: ctx.model?.id ?? "unknown",
      startedAt: Math.floor(Date.now() / 1000),
      lastPromptAtMs: Date.now(),
      approvals: [],
      host: syncConfig.hostLabel,
      ...(initialThinkingLevel ? { thinkingLevel: initialThinkingLevel } : {}),
      ...(sessionModels ? { models: sessionModels } : {}),
      ...(sessionCommands ? { commands: sessionCommands } : {}),
      ...(askWrapper !== undefined ? { askWrapper } : {}),
      ...(isSubagent ? { isSubagent: true } : {}),
      ...(envParentSessionId ? { parentSessionId: envParentSessionId } : {}),
      ...(controlServer ? { control: { endpoint: controlServer.endpoint } } : {})
    });
    // «starting» describe el arranque, no lo que publica una sesión ya de pie:
    // si ningún turno arrancó todavía, la sesión está inactiva. Publicado para
    // siempre, el cliente pinta «arrancando la sesión» sin fin.
    state.setActivity("idle");
    await publishCurrent();
    startHeartbeat();
  });

  pi.on("model_select", async (event: unknown) => {
    const model = (event as { model?: { provider: string; id: string } }).model;
    if (!model) return;
    state.update({ provider: model.provider, model: model.id });
    await publishCurrent();
  });

  pi.on("thinking_level_select", async (event: unknown) => {
    const level = isRecord(event) && typeof event.level === "string" ? event.level.trim() : "";
    if (!level) return;
    state.update({ thinkingLevel: level });
    await publishCurrent();
  });

  const tryAutoName = (rawText: string, ctx?: ExtensionContextView): boolean => {
    if (titleState !== "unset" || !sessionId) return false;
    const currentExplicit = (ctx ?? latestCtx)?.sessionManager.getSessionName?.()?.trim();
    if (currentExplicit && currentExplicit.toLowerCase() !== "unnamed") {
      titleState = "user_named";
      return false;
    }
    const derived = deriveSessionTitle(rawText);
    if (!derived) return false;
    titleState = "fallback";
    try {
      pi.setSessionName?.(derived);
    } catch {
      // Host may not support setSessionName; still publish the derived title.
    }
    state.update({ name: derived });
    return true;
  };

  pi.on("before_agent_start", async (event: unknown, ctx?: ExtensionContextView) => {
    if (ctx) latestCtx = ctx;
    if (tryAutoName(extractBeforeAgentStartText(event), ctx)) {
      await publishCurrent();
    }
    const basePrompt = isRecord(event) && typeof event.systemPrompt === "string" ? event.systemPrompt : undefined;
    if (basePrompt) {
      switch (titleState) {
        case "unset":
          return {
            systemPrompt: `${basePrompt}\n\nThis session has no title yet. Once the user states an actual task (not a bare greeting), call set_session_title during your turn with a short title (max 6 words, no trailing ellipsis) summarizing the real topic.`
          };
        case "fallback": {
          const currentName = state.view().name;
          return {
            systemPrompt: `${basePrompt}\n\nThis session still has only a placeholder title ("${currentName}"). During this turn, call set_session_title with a short title (max 6 words, no trailing ellipsis) summarizing the actual task or topic of this conversation.`
          };
        }
        case "agent_titled":
        case "user_named":
          return undefined;
      }
    }
    return undefined;
  });

  pi.on("turn_start", (_event?: unknown, ctx?: ExtensionContextView) => {
    if (ctx) latestCtx = ctx;
    if (streamDebounceTimer) {
      clearTimeout(streamDebounceTimer);
      streamDebounceTimer = null;
    }
    streamQueue.length = 0;
    accumulatedLiveText = "";
    providerStreamSeenInTurn = false;
  });

  pi.on("agent_start", async (_event?: unknown, ctx?: ExtensionContextView) => {
    if (ctx) latestCtx = ctx;
    promptCount += 1;
    agentActive = true;
    activeTools = 0;
    if (streamDebounceTimer) {
      clearTimeout(streamDebounceTimer);
      streamDebounceTimer = null;
    }
    streamQueue.length = 0;
    accumulatedLiveText = "";
    providerStreamSeenInTurn = false;
    state.setLivePartial(undefined);
    state.setActivity("thinking");
    state.update({ lastPromptAtMs: Date.now() });
    await publishCurrent();
  });

  let pendingToolQuestion: {
    toolName: string;
    questions: ApprovalQuestionPayload[];
    summary: string;
    choiceOptions?: Array<{ label: string; value: string }>;
    allowCustomResponse?: boolean;
    autoAnswerRecommendedOptions?: string[];
    questionItems?: Array<{
      question: string;
      multiSelect: boolean;
      options: Array<{ label: string; preview?: string }>;
    }>;
  } | null = null;

  pi.on("provider_stream_event", (event: unknown) => {
    const data = isRecord(event) && "data" in event ? event.data : event;
    if (extractTextDelta(data)) {
      providerStreamSeenInTurn = true;
    }
    streamQueue.push(data);
    processStreamQueue();
  });

  pi.on("message_update", (event: unknown) => {
    if (providerStreamSeenInTurn) return;
    if (!isRecord(event) || !isRecord(event.assistantMessageEvent)) return;
    const ame = event.assistantMessageEvent;
    if (ame.type !== "text_delta" || typeof ame.delta !== "string" || ame.delta.length === 0) return;
    streamQueue.push(ame);
    processStreamQueue();
  });

  pi.on("tool_call", async (_event: unknown, ctx?: ExtensionContextView) => {
    if (ctx) {
      latestCtx = ctx;
      installConfirmBridge(ctx);
    }
    return undefined;
  });

  pi.on("tool_execution_start", async (event: unknown, ctx?: ExtensionContextView) => {
    if (ctx) {
      latestCtx = ctx;
      installConfirmBridge(ctx);
    }
    const ev = event as { toolName?: unknown; args?: unknown };
    const toolName = String(ev?.toolName ?? "");
    activeTools += 1;
    state.setActivity(toolName === "edit" || toolName === "write" ? "editing" : "tooling");

    const args = ev?.args as Record<string, unknown> | undefined;
    if (toolName === "ask_user_choice" && args && typeof args.question === "string") {
      const choiceOptions = Array.isArray(args.options)
        ? (args.options as Array<Record<string, unknown>>)
            .map((opt, idx) => {
              const label =
                typeof opt?.label === "string"
                  ? opt.label
                  : typeof opt?.description === "string"
                    ? opt.description
                    : String(opt?.value ?? "");
              const value = typeof opt?.value === "string" ? opt.value : `choice-${idx + 1}`;
              return label ? { label, value } : null;
            })
            .filter((entry): entry is { label: string; value: string } => entry !== null)
        : [];
      const autoAnswerRecommendedOptions = autoAnswerRecommendationsForChoice({
        question: args.question,
        options: choiceOptions.map((option) => ({
          label: option.label,
          description: "",
          value: option.value
        })),
        allowCustomResponse: args.allowCustomResponse !== false,
        ...(typeof args.reversible === "boolean" ? { reversible: args.reversible } : {}),
        ...(typeof args.recommendedOption === "string" ? { recommendedOption: args.recommendedOption } : {})
      } satisfies AskChoiceParams);
      pendingToolQuestion = {
        toolName,
        questions: [{ q: args.question, type: "radio", options: choiceOptions.map((o) => o.label) }],
        summary: args.question,
        choiceOptions,
        allowCustomResponse: args.allowCustomResponse !== false,
        ...(autoAnswerRecommendedOptions ? { autoAnswerRecommendedOptions } : {})
      };
    } else if (toolName === "ask_user_question" && args && Array.isArray(args.questions)) {
      const questions: ApprovalQuestionPayload[] = [];
      const questionItems: Array<{
        question: string;
        multiSelect: boolean;
        options: Array<{ label: string; preview?: string }>;
      }> = [];
      const declaredQuestions: AskQuestionData[] = [];
      for (const q of args.questions as Array<Record<string, unknown>>) {
        if (!q || typeof q.question !== "string") continue;
        const rawOpts = Array.isArray(q.options)
          ? (q.options as Array<Record<string, unknown>>)
              .map((opt) => {
                const label =
                  typeof opt?.label === "string"
                    ? opt.label
                    : typeof opt?.description === "string"
                      ? opt.description
                      : "";
                const preview = typeof opt?.preview === "string" ? opt.preview : undefined;
                return label ? { label, ...(preview ? { preview } : {}) } : null;
              })
              .filter((entry): entry is { label: string; preview?: string } => entry !== null)
          : [];
        questions.push({
          q: q.question,
          type: q.multiSelect ? "check" : "radio",
          options: rawOpts.map((o) => o.label)
        });
        questionItems.push({
          question: q.question,
          multiSelect: Boolean(q.multiSelect),
          options: rawOpts
        });
        declaredQuestions.push({
          question: q.question,
          header: typeof q.header === "string" ? q.header : "",
          options: rawOpts.map((option) => ({ label: option.label, description: "" })),
          ...(typeof q.multiSelect === "boolean" ? { multiSelect: q.multiSelect } : {}),
          ...(typeof q.reversible === "boolean" ? { reversible: q.reversible } : {}),
          ...(typeof q.recommendedOption === "string" ? { recommendedOption: q.recommendedOption } : {})
        });
      }
      if (questions.length > 0) {
        const autoAnswerRecommendedOptions = autoAnswerRecommendationsForQuestions(declaredQuestions);
        pendingToolQuestion = {
          toolName,
          questions,
          summary: questions[0].q,
          questionItems,
          ...(autoAnswerRecommendedOptions ? { autoAnswerRecommendedOptions } : {})
        };
      }
    }

    await publishCurrent();
  });

  pi.on("tool_execution_end", async (event: unknown, ctx?: ExtensionContextView) => {
    if (ctx) latestCtx = ctx;
    activeTools = Math.max(0, activeTools - 1);
    pendingToolQuestion = null;
    if (activeTools > 0) {
      // Another parallel tool call is still running; stay active.
    } else if (agentActive) {
      // Mid-turn: never emit idle/error before agent_end so "done" fires once.
      state.setActivity("thinking");
    } else {
      const isError = Boolean((event as { isError?: unknown }).isError);
      state.setActivity(isError ? "error" : "idle");
    }
    await publishCurrent();
  });

  pi.on("agent_end", async (_event?: unknown, ctx?: ExtensionContextView) => {
    if (ctx) latestCtx = ctx;
    agentActive = false;
    activeTools = 0;
    if (streamDebounceTimer) {
      clearTimeout(streamDebounceTimer);
      streamDebounceTimer = null;
    }
    streamQueue.length = 0;
    accumulatedLiveText = "";
    providerStreamSeenInTurn = false;
    state.setLivePartial(undefined);
    state.setActivity("idle");
    await publishCurrent({ force: true });
  });

  pi.on("session_shutdown", async () => {
    agentActive = false;
    activeTools = 0;
    stopHeartbeat();
    if (confirmBridgeTimer) {
      clearInterval(confirmBridgeTimer);
      confirmBridgeTimer = null;
    }
    if (streamDebounceTimer) {
      clearTimeout(streamDebounceTimer);
      streamDebounceTimer = null;
    }
    if (controlServer) {
      controlServer.stop();
      controlServer = null;
    }
    if (inboxClient) {
      inboxClient.stop();
      inboxClient = null;
    }
    if (!sessionId) return;
    try {
      await retireSession(sessionId);
    } catch {
      // The daemon may already be gone; nothing stays live that should not.
    }
  });

  for (const [channel, kind] of Object.entries(BLOCKED_CHANNELS)) {
    pi.events.on(channel, (data: unknown) => {
      const active = (data as { active?: unknown })?.active === true;
      const current = state.view().approvals.filter((approval) => approval.kind !== kind);
      if (active) {
        const matchesTool =
          (kind === "choice" && pendingToolQuestion?.toolName === "ask_user_choice") ||
          (kind === "question" && pendingToolQuestion?.toolName === "ask_user_question");
        current.push({
          id: `${channel}:${promptCount}`,
          kind,
          summary:
            matchesTool && pendingToolQuestion?.summary
              ? pendingToolQuestion.summary
              : kind === "choice"
              ? "Decisión pendiente en esta sesión"
              : "Pregunta pendiente en esta sesión",
          askedAt: Date.now(),
          questions: matchesTool ? pendingToolQuestion?.questions : undefined,
          ...(matchesTool && pendingToolQuestion?.toolName === "ask_user_choice" && pendingToolQuestion.allowCustomResponse === false
            ? { allowCustomResponse: false }
            : {}),
          ...(matchesTool && pendingToolQuestion?.autoAnswerRecommendedOptions
            ? { autoAnswerRecommendedOptions: [...pendingToolQuestion.autoAnswerRecommendedOptions] }
            : {})
        });
      }
      state.setApprovals(current);
      void publishCurrent();
    });
  }
}
