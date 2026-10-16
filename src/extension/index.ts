import { resolveSyncConfig } from "../shared/config.js";
import { SessionState } from "./state.js";
import { publishSession, retireSession } from "./transport.js";
import type { SessionApproval } from "../shared/types.js";

/** The channels this session's own blockers arrive on. Payload is `{ active: boolean }`. */
const BLOCKED_CHANNELS: Record<string, SessionApproval["kind"]> = {
  "gentle-pi:ask-user-question:blocked": "question",
  "gentle-pi:ask-user-choice:blocked": "choice"
};

interface SessionManagerView {
  getSessionId(): string;
  getSessionName?(): string | undefined;
}

interface ExtensionContextView {
  cwd: string;
  model?: { provider: string; id: string };
  sessionManager: SessionManagerView;
}

interface PiHost {
  on(event: string, handler: (event: unknown, ctx: ExtensionContextView) => unknown): void;
  events: { on(channel: string, handler: (data: unknown) => void): () => void };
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
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let promptCount = 0;

  const publishCurrent = async (options: { force?: boolean } = {}): Promise<void> => {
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

  pi.on("session_start", async (_event: unknown, ctx: ExtensionContextView) => {
    sessionId = ctx.sessionManager.getSessionId();
    state.startSession({
      sessionId,
      name: ctx.sessionManager.getSessionName?.() ?? "unnamed",
      cwd: ctx.cwd,
      provider: ctx.model?.provider ?? "unknown",
      model: ctx.model?.id ?? "unknown",
      startedAt: Math.floor(Date.now() / 1000),
      lastPromptAtMs: Date.now(),
      approvals: []
    });
    await publishCurrent();
    startHeartbeat();
  });

  pi.on("model_select", async (event: unknown) => {
    const model = (event as { model?: { provider: string; id: string } }).model;
    if (!model) return;
    state.update({ provider: model.provider, model: model.id });
    await publishCurrent();
  });

  pi.on("agent_start", async () => {
    promptCount += 1;
    state.setActivity("thinking");
    state.update({ lastPromptAtMs: Date.now() });
    await publishCurrent();
  });

  pi.on("tool_execution_start", async (event: unknown) => {
    const toolName = String((event as { toolName?: unknown }).toolName ?? "");
    state.setActivity(toolName === "edit" || toolName === "write" ? "editing" : "tooling");
    await publishCurrent();
  });

  pi.on("tool_execution_end", async (event: unknown) => {
    const isError = Boolean((event as { isError?: unknown }).isError);
    state.setActivity(isError ? "error" : "idle");
    await publishCurrent();
  });

  pi.on("agent_end", async () => {
    state.setActivity("idle");
    await publishCurrent();
  });

  pi.on("session_shutdown", async () => {
    stopHeartbeat();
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
        current.push({
          id: `${channel}:${promptCount}`,
          kind,
          summary: kind === "choice" ? "Decisión pendiente en esta sesión" : "Pregunta pendiente en esta sesión",
          askedAt: Date.now()
        });
      }
      state.setApprovals(current);
      void publishCurrent();
    });
  }
}
