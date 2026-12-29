import { basename, join } from "node:path";
import { homedir } from "node:os";
import { resolveSyncConfig } from "../shared/config.js";
import { readLatestThinkingLevel, readThreadEntries, readTodoState } from "../shared/thread.js";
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
import { createAskTools, type AskToolDefinition } from "./ask-wrapper.js";
import { createPeerTools } from "./peer-tools.js";
import type { ApprovalQuestionPayload, ControlCommand, SessionAggregate, SessionApproval } from "../shared/types.js";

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
  };
}

interface PiHost {
  registerTool?: (tool: AskToolDefinition) => void;
  getCommands?: () => readonly CommandLikeView[];
  getAllTools?: () => Array<{ name: string; sourceInfo?: { path?: string } }>;
  setModel?: (model: ModelLikeView) => Promise<boolean>;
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
  let confirmCount = 0;
  let selectCount = 0;
  let inputCount = 0;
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

  const resolveInputAnswer = (text: string, title: string): string => {
    const trimmed = text.trim();
    const prefix = `${title}:`;
    return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length).trim() : trimmed;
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
        hasPhoneChannel: () => controlServer !== null,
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
      typeof ui.input !== "function"
    ) {
      return;
    }
    patchedUi.add(ui);

    if (typeof ui.confirm === "function") {
      const originalConfirm = ui.confirm.bind(ui);
      ui.confirm = async (title, message, options) => {
        if (!controlServer) return originalConfirm(title, message, options);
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
        if (!controlServer || pendingPhoneAnswer) return originalSelect(title, options, dialogOptions);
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
        if (!controlServer || pendingPhoneAnswer) return originalInput(title, placeholder, dialogOptions);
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
      text?: string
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
          const outcome = await handleControlCommand(frame.command, frame.model, frame.image, frame.text);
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
      }
    } catch {
      // Peer tool registration must never crash session_start.
    }
    const publishedName = ctx.sessionManager.getSessionName?.()?.trim();
    const fallbackName = (ctx.cwd ? basename(ctx.cwd) : "") || sessionId;
    const isSubagent = process.env.GENTLE_PI_AGENTS_CHILD === "1";
    const envParentSessionId = process.env.GENTLE_PI_PARENT_SESSION_ID?.trim() || undefined;
    state.startSession({
      sessionId,
      name: publishedName && publishedName.toLowerCase() !== "unnamed" ? publishedName : fallbackName,
      cwd: ctx.cwd,
      provider: ctx.model?.provider ?? "unknown",
      model: ctx.model?.id ?? "unknown",
      startedAt: Math.floor(Date.now() / 1000),
      lastPromptAtMs: Date.now(),
      approvals: [],
      host: syncConfig.hostLabel,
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
      const options = Array.isArray(args.options)
        ? (args.options as Array<Record<string, unknown>>)
            .map((opt) => (typeof opt?.label === "string" ? opt.label : typeof opt?.description === "string" ? opt.description : String(opt?.value ?? "")))
            .filter(Boolean)
        : [];
      pendingToolQuestion = {
        toolName,
        questions: [{ q: args.question, type: "radio", options }],
        summary: args.question
      };
    } else if (toolName === "ask_user_question" && args && Array.isArray(args.questions)) {
      const questions: ApprovalQuestionPayload[] = [];
      for (const q of args.questions as Array<Record<string, unknown>>) {
        if (!q || typeof q.question !== "string") continue;
        const opts = Array.isArray(q.options)
          ? (q.options as Array<Record<string, unknown>>)
              .map((opt) => (typeof opt?.label === "string" ? opt.label : typeof opt?.description === "string" ? opt.description : ""))
              .filter(Boolean)
          : [];
        questions.push({
          q: q.question,
          type: q.multiSelect ? "check" : "radio",
          options: opts
        });
      }
      if (questions.length > 0) {
        pendingToolQuestion = {
          toolName,
          questions,
          summary: questions[0].q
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
          questions: matchesTool ? pendingToolQuestion?.questions : undefined
        });
      }
      state.setApprovals(current);
      void publishCurrent();
    });
  }
}
