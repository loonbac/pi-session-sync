/**
 * What one live Pi session publishes about itself, and what the PWA reads.
 *
 * Every field is observed, never invented: the extension reads its own session
 * (id, name, cwd, model, activity) and reports it. A session the daemon never
 * heard from simply is not in the aggregate.
 */
export type SessionActivity = "starting" | "thinking" | "tooling" | "editing" | "idle" | "error" | "unknown";

export type SessionSource = "published" | "attached" | "transcript";

export type ControlCommand = "abort" | "set-model" | "set-thinking-level" | "compact" | "reload" | "send-image" | "answer" | "send" | "read-thread";

/** Pi thinking/reasoning levels, in increasing effort order. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelValue = (typeof THINKING_LEVELS)[number];

export interface InboxSender {
  sessionId: string;
  name?: string;
  host?: string;
}

export interface ControlRequestFrame {
  version: 1;
  kind: "control";
  id: string;
  command: ControlCommand;
  /** Only for set-model: the model to switch this session to. */
  model?: { provider: string; id: string };
  /** Only for set-thinking-level: the effort level to apply. */
  thinkingLevel?: string;
  /** Only for send-image: base64 image plus an optional caption. */
  image?: { mediaType: string; data: string; text?: string };
  /** Only for answer/send: the text payload to deliver to the session. */
  text?: string;
  /** Optional peer sender attribution when delivered via cross-host /send. */
  sender?: InboxSender;
  /** Only for read-thread: return entries newer than this timestamp. */
  since?: string;
}

/** One slash command the session itself offers (extension/prompt/skill), as published to the PWA. */
export interface SessionCommandInfo {
  name: string;
  description?: string;
  source: string;
}

/** One model the session can switch to, as published to the PWA. */
export interface SessionModelInfo {
  provider: string;
  id: string;
  name?: string;
  /** Advertised context window in tokens, when the model metadata carries it. */
  contextWindow?: number;
}

export interface ControlResponseFrame {
  version: 1;
  kind: "control-result";
  id: string;
  ok: boolean;
  error?: string;
  /** Only for read-thread: transcript snapshot returned by the session's own host. */
  thread?: { entries: unknown[]; todos: unknown[]; thinkingLevel?: string };
}

export interface ApprovalQuestionPayload {
  q: string;
  type: "radio" | "check";
  options: string[];
}

export interface SessionApproval {
  /** Stable id of the pending question or consent inside the session. */
  id: string;
  /** What is waiting: a question, a choice, or a consent. */
  kind: string;
  /** One line for the phone screen, written by the session that asks. */
  summary: string;
  /** Detail body for confirm prompts (the exact command or question text). */
  message?: string;
  /** When it was asked, in milliseconds. */
  askedAt: number;
  /** Structured questions payload when captured from the tool. */
  questions?: ApprovalQuestionPayload[];
  /**
   * Agent-declared safe default per question (aligned by index with questions),
   * present only when every question was explicitly marked reversible with a
   * recommended option that exists in its options. Never set for confirm or
   * allowCustomResponse=false approvals.
   */
  autoAnswerRecommendedOptions?: string[];
  /** False for closed prompts (provider consent, maintenance, exact-token): never auto-answered. */
  allowCustomResponse?: boolean;
}

/** Status of the workspace-free home agent session (GET /home-agent). */
export interface HomeAgentStatus {
  sessionId: string | null;
  live: boolean;
  conversations: Array<{ sessionId: string; live: boolean }>;
}

export interface LivePartial {
  text: string;
  updatedAtMs: number;
}

export interface SessionPublish {
  app: "pi-session-sync";
  sessionId: string;
  name: string;
  cwd: string;
  provider: string;
  model: string;
  activity: SessionActivity;
  /** When the session started, in seconds. One clock per session. */
  startedAt: number;
  /** What this session is currently waiting on the user for. */
  approvals: SessionApproval[];
  /** When the user last started work here, in milliseconds. Foreground signal. */
  lastPromptAtMs?: number;
  /** Live in-progress text delta from provider streaming. */
  livePartial?: LivePartial;
  /** Control channel endpoint for out-of-band commands like abort. */
  control?: { endpoint: string };
  /** Models this session can switch to (scoped set, else the full registry). Absent when the session exposes none. */
  models?: SessionModelInfo[];
  /** Slash commands this session offers (from ctx.getCommands()). Absent when it exposes none. */
  commands?: SessionCommandInfo[];
  /** True when the effective ask_user_choice definition is this extension's wrapper (T7). */
  askWrapper?: boolean;
  /** True when this Pi process runs as a delegated subagent child (`GENTLE_PI_AGENTS_CHILD=1`). */
  isSubagent?: boolean;
  /** Parent session id when this session is a subagent of a live main session. */
  parentSessionId?: string;
  /** Latest thinking/effort level (e.g. "low", "medium", "high", "max"). */
  thinkingLevel?: string;
  /** Hostname where this Pi session is running (e.g. "vps-hostbrr", "nixos-pc"). */
  host?: string;
}

export interface SessionSnapshot extends SessionPublish {
  /** When the daemon last heard from this session, in milliseconds. */
  lastSeen: number;
  /** Where this session entry was discovered. */
  source?: SessionSource;
  /** True only when the daemon could actually send to it via a live presence socket. */
  reachable?: boolean;
  /** True when the web daemon's SessionManager spawned this session (closable from the web). */
  managed?: boolean;
  /** True for workspace-free home-agent sessions (daemon-persisted free conversations). */
  homeAgent?: boolean;
}

export type SubagentStatus =
  | "starting"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "unknown";

export interface SubagentSummary {
  id: string;
  agent: string;
  label: string;
  status: SubagentStatus;
  parentSessionId?: string;
  model?: string;
  startedAt?: number;
  endedAt?: number;
  lastActivityAt?: number;
  turns?: number;
  toolCalls?: number;
  /** Latest step, error, or short result summary — already bounded server-side. */
  summary?: string;
}

export interface SessionAggregate {
  sessions: SessionSnapshot[];
  /** Live subagents across this machine, counted from their task records. */
  subagents: number;
  /** Hostname of the sync hub serving this aggregate. */
  daemonHost?: string;
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: PushSubscriptionKeys;
  createdAt: number;
}

export interface PushPayload {
  kind: "approval" | "done" | "error";
  tag: string;
  title: string;
  body: string;
  sessionId: string;
}

export type QuotaWindow = "monthly" | "weekly" | "5h" | "pack";

export interface QuotaBucket {
  id: string;
  name: string;
  window: QuotaWindow;
  /** Fraction remaining in [0, 1]. */
  remainingFraction: number;
  /** ISO-8601 timestamp when this bucket resets; absent when intact/unbounded or unreported. */
  resetTime?: string;
  /** Remaining credit count when reported by a pack-based meter (e.g. WorkBuddy). */
  remaining?: number;
  /** Total pack credit capacity when reported by a pack-based meter (e.g. WorkBuddy). */
  limit?: number;
}

export interface QuotaGroup {
  /** Stable normalized group id, e.g. "gemini" or "claude". */
  id: string;
  label: string;
  buckets: QuotaBucket[];
}

export type ProviderQuotaState =
  | { kind: "idle" }
  | { kind: "ok"; fetchedAt: number; groups: QuotaGroup[] }
  | { kind: "stale"; fetchedAt: number; groups: QuotaGroup[]; error: string }
  | { kind: "error"; error: string; attemptedAt: number };

export interface QuotaSnapshot {
  updatedAt: number;
  providers: {
    antigravity: ProviderQuotaState;
    opencode: ProviderQuotaState;
    workbuddy: ProviderQuotaState;
  };
}

export interface PluginUpdateItem {
  name: string;
  kind: "npm" | "git" | "pi";
  currentVersion: string;
  latestVersion: string;
}

export type PluginUpdatePhase = "stopping_sessions" | "installing" | "reopening_sessions";

export type PluginUpdateState =
  | { kind: "idle"; lastCheckedAt: number | null; lastUpdatedAt: number | null }
  | { kind: "checking"; lastCheckedAt: number | null; lastUpdatedAt: number | null }
  | {
      kind: "available";
      checkedAt: number;
      lastUpdatedAt: number | null;
      updates: PluginUpdateItem[];
    }
  | {
      kind: "updating";
      startedAt: number;
      updates: PluginUpdateItem[];
      phase: PluginUpdatePhase;
      sessionCount: number;
    }
  | {
      kind: "error";
      attemptedAt: number;
      lastCheckedAt: number | null;
      lastUpdatedAt: number | null;
      error: string;
      updates: PluginUpdateItem[];
    };
