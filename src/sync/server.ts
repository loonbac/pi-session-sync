import http from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readHeadEntries, readLatestThinkingLevel, readThreadEntries, readTodoState } from "../shared/thread.js";
import { cleanPreviewText, deriveSessionTitle } from "../shared/session-title.js";
import { THINKING_LEVELS } from "../shared/types.js";
import type {
  ControlCommand,
  ControlRequestFrame,
  ControlResponseFrame,
  InboxSender,
  PluginUpdateState,
  QuotaSnapshot,
  SessionPublish,
  SubagentSummary
} from "../shared/types.js";
import { resolveSyncConfig } from "../shared/config.js";
import { type SessionRegistry } from "./registry.js";
import { defaultPresenceDirectory, ControlError, ForwardError, forwardControl, forwardMessage } from "./forward.js";
import { createSessionInbox, InboxDispatchError } from "./inbox.js";
import { EngramUnavailableError, type EngramReader } from "./engram.js";
import {
  BrowserBridgeError,
  type BrowserBridge,
  type BrowserInputEvent,
  type BrowserNavigateAction,
  type BrowserTabAction
} from "./browser.js";
import { acceptWebSocketUpgrade, type ServerWebSocket } from "./ws-frame.js";
import { listFolders, isGitDirectory, FolderListError } from "./folders.js";
import type { WorkspaceRecord, WorkspaceStore } from "./workspaces.js";
import { inspectWorkspaceGit, WorkspaceGitError } from "./workspace-git.js";
import {
  listWorkspaceFiles,
  readWorkspaceTextFile,
  WorkspaceFileError
} from "./workspace-files.js";
import { SessionManagerError, type SessionManager } from "./session-manager.js";
import { createSessionNotifier } from "./notify-diff.js";
import { validatePushSubscription, type WebPushService } from "./web-push.js";
import type { CloudflareAccessVerifier } from "./cloudflare-access.js";
import type { QuotaTracker } from "./quota-tracker.js";
import type { PluginUpdater } from "./plugin-updater.js";
import type { PendingMessageStore } from "./pending-messages.js";
import { createTokenUsageAggregator, type TokenUsageAggregator } from "./token-usage.js";
import {
  createClientErrorLog,
  formatClientErrorLogLine,
  parseClientErrorKind,
  type ClientErrorLog
} from "./client-errors.js";

const IDLE_PLUGIN_UPDATE_STATE: PluginUpdateState = {
  kind: "idle",
  lastCheckedAt: null,
  lastUpdatedAt: null
};

const IDLE_QUOTA_SNAPSHOT: QuotaSnapshot = {
  updatedAt: 0,
  providers: {
    antigravity: { kind: "idle" },
    opencode: { kind: "idle" },
    workbuddy: { kind: "idle" }
  }
};

/**
 * The home agent is one managed Pi session not tied to any workspace: its
 * id persists across daemon restarts (state file) so the same free-form
 * conversation resumes, and it never appears as a workspace session.
 */
export type HomeSessionMode = "persistent" | "close-on-switch";

interface HomeAgentState {
  latest: string | null;
  sessionIds: string[];
  modes: Record<string, HomeSessionMode>;
}

export function homeSessionMode(state: HomeAgentState, sessionId: string): HomeSessionMode {
  return state.modes[sessionId] ?? "persistent";
}

function readHomeAgentState(file: string | undefined): HomeAgentState {
  const empty: HomeAgentState = { latest: null, sessionIds: [], modes: {} };
  if (!file) return empty;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(parsed)) return empty;
    const ids = Array.isArray(parsed.sessionIds)
      ? parsed.sessionIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
    const latest =
      typeof parsed.sessionId === "string" && parsed.sessionId.length > 0
        ? parsed.sessionId
        : (ids[0] ?? null);
    const modes: Record<string, HomeSessionMode> = {};
    if (isRecord(parsed.modes)) {
      for (const [id, mode] of Object.entries(parsed.modes)) {
        if (mode === "persistent" || mode === "close-on-switch") modes[id] = mode;
      }
    }
    return { latest, sessionIds: latest && !ids.includes(latest) ? [latest, ...ids] : ids, modes };
  } catch {
    // Missing or corrupt state reads as "never started".
    return empty;
  }
}

function writeHomeAgentState(file: string | undefined, state: HomeAgentState): void {
  if (!file) return;
  try {
    const tmp = `${file}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ sessionId: state.latest, sessionIds: state.sessionIds, modes: state.modes }),
      "utf8"
    );
    renameSync(tmp, file);
  } catch {
    // Persistence is best-effort: the spawn already succeeded.
  }
}

/**
 * Auto-resumes persistent home conversations after a daemon restart (the
 * deploy restart used to kill the free-agent session with no way back but
 * manual resume). close-on-switch conversations stay dead until opened.
 * Bounded to the most recent `max` persistent ids, spawned sequentially.
 */
export async function resumePersistentHomeSessions(
  manager: SessionManager,
  homeAgentFile: string | undefined,
  max = 3
): Promise<string[]> {
  const state = readHomeAgentState(homeAgentFile);
  const live = new Set(manager.list().map((session) => session.sessionId));
  const targets = state.sessionIds
    .filter((id) => !live.has(id) && homeSessionMode(state, id) === "persistent")
    .slice(0, Math.max(1, max));
  const resumed: string[] = [];
  for (const sessionId of targets) {
    try {
      const result = await manager.start({ workspaceId: "home", path: homedir(), resumeSessionId: sessionId });
      resumed.push(result.sessionId);
    } catch {
      // One failed resume must not block the others or daemon startup.
    }
  }
  return resumed;
}

export interface SyncServerOptions {
  registry: SessionRegistry;
  /** Device token every caller must present, except on `/health` and the shell. */
  token: string;
  /** Optional Cloudflare Access JWT verifier for browser/PWA API routes (never `/publish` or `/retire`). */
  cloudflareAccess?: CloudflareAccessVerifier;
  /** Live subagents behind the aggregate; 0 when there is no evidence of any. */
  subagentCount?: () => number;
  /** Bounded list of live and recent subagents for `/subagents`. */
  listSubagents?: (options?: { limit?: number; parentSessionId?: string; activeOnly?: boolean }) => SubagentSummary[];
  /**
   * Directory with the PWA shell, served without a token like the mobile
   * shell. Absent, the daemon is API-only and every unknown path is a 404.
   */
  assetsDir?: string;
  /**
   * Directory with the session presence records. Defaults to this machine's
   * agent directory; tests point it at a scratch directory instead.
   */
  presenceDir?: string;
  /**
   * Directory with the session transcripts (`<project>/`*_<sessionId>.jsonl`).
   * Read for `/thread` and the resumable list of a workspace; tests point it
   * at a scratch directory instead.
   */
  sessionsDir?: string;
  /** Filesystem root the folder explorer may list (S3). Defaults to the home directory. */
  fsRoot?: string;
  /** The managed-workspace store for `/workspaces` (S3). Absent, those routes answer 503. */
  workspaces?: WorkspaceStore;
  /** The managed-session spawner for `/sessions/start` and `/sessions/stop` (S2). */
  sessionManager?: SessionManager;
  /** Optional Web Push service for closed-app / locked-screen notifications. */
  webPush?: WebPushService;
  /** Optional provider quota tracker for `/quota`, `/quota/refresh`, and SSE `event: quota`. */
  quotaTracker?: QuotaTracker;
  /** State file holding the home (workspace-free) agent session id. Absent, the home agent starts fresh every time. */
  homeAgentFile?: string;
  /** Optional periodic Pi plugin updater for `/plugins/*`, SSE `event: plugins`, and `/sessions/start` guard. */
  pluginUpdater?: PluginUpdater;
  /** Optional read-only Engram SQLite reader for `/engram/*`. */
  engramReader?: EngramReader;
  /** Optional CDP live browser bridge for `/browser/*`. */
  browserBridge?: BrowserBridge;
  /** Optional durable per-session pending queue for offline `/send` (`queueIfOffline: true`). */
  pendingMessages?: PendingMessageStore;
  /** Optional client error log store for `POST /client-errors` and `GET /client-errors`. */
  clientErrorLog?: ClientErrorLog;
  /** Hostname label reported by this hub (`daemonHost` in `/sessions`). Defaults to `resolveSyncConfig().hostLabel`. */
  daemonHost?: string;
  /** Auto-answer agent-declared reversible ask_user_* approvals (default true). */
  autoAnswerReversible?: boolean;
}

/** One auto-answered approval, for the audit ring exposed at GET /autoanswers. */
export interface AutoAnswerAuditEntry {
  sessionId: string;
  approvalId: string;
  summary: string;
  chosenText: string;
  at: number;
}

const AUTO_ANSWER_AUDIT_LIMIT = 50;

/**
 * Synthesize the answer text for an approval whose agent declared safe
 * defaults. Returns null whenever anything is missing or mismatched: confirm
 * approvals, closed prompts, missing questions, or a recommendation that is
 * not one of its question's options are never auto-answered.
 */
function synthesizeAutoAnswer(approval: SessionPublish["approvals"][number]): string | null {
  if (approval.kind === "confirm") return null;
  if (approval.allowCustomResponse === false) return null;
  const questions = approval.questions;
  const recommendations = approval.autoAnswerRecommendedOptions;
  if (!Array.isArray(questions) || questions.length === 0) return null;
  if (!Array.isArray(recommendations) || recommendations.length !== questions.length) return null;
  const lines: string[] = [];
  for (let index = 0; index < questions.length; index++) {
    const question = questions[index];
    const label = recommendations[index];
    if (typeof label !== "string" || label.length === 0) return null;
    if (!question.options.includes(label)) return null;
    lines.push(`${question.q}: ${label}`);
  }
  const text = lines.join("\n");
  if (text.trim().length === 0 || text.length > 8192) return null;
  return text;
}

const STATIC_CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png"
};

/**
 * Resolve a request path inside the shell directory, or null when it must not
 * be served. Only single segments of a known alphabet are accepted, so an
 * encoded traversal can never disguise itself as another path and leave the root.
 */
function resolveAsset(root: string, urlPath: string): string | null {
  const path = urlPath.split("?", 1)[0];
  const trimmed = path === "/" ? "/index.html" : path;
  const parts: string[] = [];
  for (const segment of trimmed.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      if (segment === "..") return null;
      continue;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(segment)) return null;
    parts.push(segment);
  }
  if (parts.length === 0) return null;
  const resolved = resolve(root, ...parts);
  const rootResolved = resolve(root);
  if (resolved !== rootResolved && !resolved.startsWith(`${rootResolved}/`)) return null;
  return resolved;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * What the daemon accepts as one session's state.
 *
 * Strict on shape, like the transport records: a payload that is not a session
 * is a 400, never a session with invented defaults. `lastPromptAtMs` is the only
 * optional field because older senders predate the foreground signal.
 */
/**
 * A control endpoint is a filesystem capability: a unix socket the session
 * itself created, with a random token in its filename. Since only a holder of
 * the device token can publish at all, the point of this validation is not to
 * distrust the publisher but to keep a malformed or outdated payload from
 * sending the daemon to an arbitrary path (an ssh agent socket, a database
 * socket). So what is checked is the file itself: it must be a socket, and it
 * must belong to this user.
 *
 * Validating by a prefix of `tmpdir()` instead tied the channel to each
 * process's environment — the daemon inherits TMPDIR from the shell that
 * launched it while Pi has none — so every legitimate endpoint was discarded
 * and the channel silently degraded to "no-control-channel".
 */
function parseControlEndpoint(value: unknown): { endpoint: string } | null {
  if (!isRecord(value)) return null;
  const endpoint = value.endpoint;
  if (typeof endpoint !== "string" || endpoint.length === 0) return null;
  if (!endpoint.startsWith("/") || !endpoint.endsWith(".sock")) return null;
  if (endpoint.length > 107) return null; // sockaddr_un holds 108 bytes with the NUL
  try {
    const stats = lstatSync(endpoint);
    if (!stats.isSocket()) return null;
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    if (uid !== null && stats.uid !== uid) return null;
  } catch {
    // Un endpoint que todavía no existe se descarta: el próximo latido lo trae.
    return null;
  }
  return { endpoint };
}

function parsePublish(value: unknown): SessionPublish | null {
  if (!isRecord(value)) return null;
  const { app, sessionId, name, cwd, provider, model, activity, startedAt, approvals, lastPromptAtMs, livePartial, control: rawControl } = value;
  if (app !== "pi-session-sync") return null;
  if (typeof sessionId !== "string" || sessionId.length < 1) return null;
  if (typeof name !== "string" || typeof cwd !== "string") return null;
  if (typeof provider !== "string" || typeof model !== "string") return null;
  if (typeof activity !== "string" || activity.length < 1) return null;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  if (!Array.isArray(approvals)) return null;
  if (lastPromptAtMs !== undefined && (typeof lastPromptAtMs !== "number" || !Number.isFinite(lastPromptAtMs))) return null;
  const control = rawControl === undefined ? null : parseControlEndpoint(rawControl);
  if (
    livePartial !== undefined &&
    (!isRecord(livePartial) ||
      typeof livePartial.text !== "string" ||
      typeof livePartial.updatedAtMs !== "number" ||
      !Number.isFinite(livePartial.updatedAtMs))
  ) {
    return null;
  }
  const clean: SessionPublish = {
    app: "pi-session-sync",
    sessionId,
    name,
    cwd,
    provider,
    model,
    activity: activity as SessionPublish["activity"],
    startedAt,
    approvals: approvals.filter(isRecord).map((approval) => ({
      id: String(approval.id ?? ""),
      kind: String(approval.kind ?? ""),
      summary: String(approval.summary ?? ""),
      ...(typeof approval.message === "string" ? { message: approval.message } : {}),
      askedAt: typeof approval.askedAt === "number" ? approval.askedAt : 0,
      ...(Array.isArray(approval.questions)
        ? {
            questions: approval.questions.filter(isRecord).map((question) => ({
              q: String(question.q ?? ""),
              type: question.type === "check" ? "check" : "radio",
              options: Array.isArray(question.options)
                ? question.options.map((option) => String(option))
                : []
            }))
          }
        : {}),
      ...(Array.isArray(approval.autoAnswerRecommendedOptions)
        ? { autoAnswerRecommendedOptions: approval.autoAnswerRecommendedOptions.map((option) => String(option)) }
        : {}),
      ...(approval.allowCustomResponse === false ? { allowCustomResponse: false } : {})
    }))
  };
  if (lastPromptAtMs !== undefined) clean.lastPromptAtMs = lastPromptAtMs;
  if (Array.isArray(value.models)) {
    const models = value.models
      .filter(isRecord)
      .filter((entry) => typeof entry.provider === "string" && entry.provider.length > 0 && typeof entry.id === "string" && entry.id.length > 0)
      .map((entry) => ({
        provider: entry.provider as string,
        id: entry.id as string,
        ...(typeof entry.name === "string" && entry.name.length > 0 ? { name: entry.name } : {}),
        ...(typeof entry.contextWindow === "number" && Number.isFinite(entry.contextWindow) && entry.contextWindow > 0
          ? { contextWindow: entry.contextWindow }
          : {})
      }));
    if (models.length > 0) clean.models = models;
  }
  if (Array.isArray(value.commands)) {
    const commands = value.commands
      .filter(isRecord)
      .filter((entry) => typeof entry.name === "string" && entry.name.trim().length > 0)
      .map((entry) => ({
        name: (entry.name as string).trim(),
        ...(typeof entry.description === "string" && entry.description.length > 0 ? { description: entry.description } : {}),
        source: typeof entry.source === "string" && entry.source.length > 0 ? entry.source : "extension"
      }));
    if (commands.length > 0) clean.commands = commands;
  }
  if (typeof value.askWrapper === "boolean") clean.askWrapper = value.askWrapper;
  if (value.isSubagent === true) clean.isSubagent = true;
  if (typeof value.parentSessionId === "string" && value.parentSessionId.trim().length > 0 && value.parentSessionId.length <= 128) {
    clean.parentSessionId = value.parentSessionId.trim();
  }
  if (typeof value.thinkingLevel === "string" && value.thinkingLevel.trim().length > 0 && value.thinkingLevel.length <= 32) {
    clean.thinkingLevel = value.thinkingLevel.trim();
  }
  if (typeof value.host === "string" && value.host.trim().length > 0 && value.host.trim().length <= 128) {
    clean.host = value.host.trim();
  }
  if (control) clean.control = control;
  if (livePartial !== undefined) {
    clean.livePartial = {
      text: (livePartial as Record<string, unknown>).text as string,
      updatedAtMs: (livePartial as Record<string, unknown>).updatedAtMs as number
    };
  }
  return clean;
}


const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** Tope del listado de reanudables de un workspace (S4). */
const WORKSPACE_SESSIONS_LIMIT = 50;
const MAX_PREVIEW_CHARS = 200;

interface WorkspaceSessionSummary {
  sessionId: string;
  name: string;
  updatedAt: number;
  preview: string;
}

/** Lee hasta `maxBytes` del comienzo del archivo (nunca el archivo entero). */
function readHeadChunk(filePath: string, maxBytes: number): string | null {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.alloc(maxBytes);
    const read = readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.toString("utf8", 0, read);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// El escaneo de reanudables toca cientos de transcripts: la cabecera (cwd) y
// el nombre declarado se cachean por mtime+size para no re-leer en cada request.
const MAX_HEAD_META_CACHE = 4096;
const headCwdCache = new Map<string, { mtimeMs: number; size: number; cwd: string | null }>();
const headNameCache = new Map<string, { mtimeMs: number; size: number; name: string | null }>();
const headEntriesCache = new Map<string, { mtimeMs: number; size: number; entries: ReturnType<typeof readHeadEntries> }>();

/** Entradas de la cabeza del transcript, cacheadas por mtime+size (el listado las pide en cada request). */
function headEntriesCached(filePath: string, mtimeMs: number, size: number): ReturnType<typeof readHeadEntries> {
  const cached = headEntriesCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.entries;
  const entries = readHeadEntries(filePath);
  headEntriesCache.set(filePath, { mtimeMs, size, entries });
  while (headEntriesCache.size > 256) {
    const oldest = headEntriesCache.keys().next().value;
    if (oldest === undefined) break;
    headEntriesCache.delete(oldest);
  }
  return entries;
}

function cacheHeadMeta<K>(cache: Map<string, K>, key: string, value: K): void {
  cache.set(key, value);
  if (cache.size > MAX_HEAD_META_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** El `cwd` que la cabecera `type:"session"` del transcript declara, o null. Solo lee la cabeza. */
function transcriptHeadCwd(filePath: string, mtimeMs: number, size: number): string | null {
  const cached = headCwdCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.cwd;
  const raw = readHeadChunk(filePath, 64 * 1024);
  if (raw === null) return null;
  for (const line of raw.split("\n", 20)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const record = parsed as Record<string, unknown>;
    if (record.type === "session" && typeof record.cwd === "string") {
      cacheHeadMeta(headCwdCache, filePath, { mtimeMs, size, cwd: record.cwd });
      return record.cwd;
    }
  }
  cacheHeadMeta(headCwdCache, filePath, { mtimeMs, size, cwd: null });
  return null;
}

/** Último nombre declarado vía `session_info` en el transcript, o null. */
/** Último nombre `session_info` dentro de un chunk ya leído, o null. */
function nameFromChunk(raw: string): string | null {
  let name: string | null = null;
  for (const line of raw.split("\n")) {
    if (!line.includes("\"session_info\"")) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" && parsed !== null &&
        (parsed as Record<string, unknown>).type === "session_info" &&
        typeof (parsed as Record<string, unknown>).name === "string" &&
        ((parsed as Record<string, unknown>).name as string).trim().length > 0
      ) {
        name = ((parsed as Record<string, unknown>).name as string).trim();
      }
    } catch {
      continue;
    }
  }
  return name;
}

/** Lee el rango [from, to) del archivo. */
function readRange(filePath: string, from: number, to: number): string | null {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return null;
  }
  try {
    const len = to - from;
    const buffer = Buffer.alloc(len);
    let total = 0;
    while (total < len) {
      const n = readSync(fd, buffer, total, len - total, from + total);
      if (n <= 0) break;
      total += n;
    }
    return buffer.toString("utf8", 0, total);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// Índice incremental de nombres: los transcripts son append-only, así que
// tras el primer escaneo completo solo se leen las líneas nuevas desde el
// último offset consumido (líneas completas; la última parcial se re-lee).
// Exacto como el escaneo total, sin re-leer en cada request.
const MAX_NAME_INDEX = 1024;
const nameIndex = new Map<string, { offset: number; name: string | null; fingerprint: string }>();
const FINGERPRINT_BYTES = 64 * 1024;

/**
 * Huella (sha1) del prefijo ya escaneado: cabeza y cola-de-prefijo. Un
 * rewrite in-place (mismo o mayor tamaño) cambia la huella y obliga al
 * re-escaneo completo; un append puro no la toca.
 */
function prefixFingerprint(filePath: string, offset: number): string | null {
  const hash = createHash("sha1");
  const ranges: Array<[number, number]> = [[0, Math.min(offset, FINGERPRINT_BYTES)]];
  if (offset > FINGERPRINT_BYTES) ranges.push([offset - FINGERPRINT_BYTES, offset]);
  for (const [from, to] of ranges) {
    const raw = readRange(filePath, from, to);
    if (raw === null) return null;
    hash.update(raw, "utf8");
  }
  return hash.digest("hex");
}

function scanCompleteLines(raw: string, baseOffset: number): { name: string | null; nextOffset: number } {
  // El nombre se busca en todas las líneas del chunk, incluida una última
  // línea JSON completa sin \n (como en el escaneo total previo); una línea
  // parcial simplemente no parsea. El offset solo avanza tras el último \n
  // y en BYTES UTF-8: un offset en caracteres queda atrás en transcripts
  // multibyte y un rewrite más chico tomaba la rama incremental con el
  // nombre viejo.
  const name = nameFromChunk(raw);
  const lastNl = raw.lastIndexOf("\n");
  if (lastNl < 0) return { name, nextOffset: baseOffset };
  return { name, nextOffset: baseOffset + Buffer.byteLength(raw.slice(0, lastNl + 1), "utf8") };
}

function transcriptSessionName(filePath: string, mtimeMs: number, size: number): string | null {
  const cached = headNameCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.name;
  const indexed = nameIndex.get(filePath);
  let name: string | null = null;
  let offset = 0;
  let scanned = false;
  if (indexed && size >= indexed.offset && size - indexed.offset <= 64 * 1024 * 1024 && prefixFingerprint(filePath, indexed.offset) === indexed.fingerprint) {
    const raw = readRange(filePath, indexed.offset, size);
    if (raw !== null) {
      const delta = scanCompleteLines(raw, indexed.offset);
      name = delta.name ?? indexed.name;
      offset = delta.nextOffset;
      scanned = true;
    }
  }
  if (!scanned) {
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch {
      cacheHeadMeta(headNameCache, filePath, { mtimeMs, size, name: null });
      return null;
    }
    const full = scanCompleteLines(raw, 0);
    name = full.name;
    offset = full.nextOffset;
  }
  nameIndex.set(filePath, { offset, name, fingerprint: prefixFingerprint(filePath, offset) ?? "" });
  while (nameIndex.size > MAX_NAME_INDEX) {
    const oldest = nameIndex.keys().next().value;
    if (oldest === undefined) break;
    nameIndex.delete(oldest);
  }
  cacheHeadMeta(headNameCache, filePath, { mtimeMs, size, name });
  return name;
}

/**
 * Las sesiones reanudables de un workspace (S4): transcripts cuyo
 * `type:"session"` declara el cwd de ese workspace, más recientes primero y
 * con tope, cada uno con un vistazo de su primer mensaje de usuario.
 */
function listWorkspaceSessions(sessionsDir: string, workspacePath: string): WorkspaceSessionSummary[] {
  const wanted = resolve(workspacePath);
  const candidates: Array<{ sessionId: string; cwd: string; updatedAt: number; size: number; filePath: string }> = [];
  let projects: string[];
  try {
    projects = readdirSync(sessionsDir);
  } catch {
    return [];
  }
  for (const project of projects) {
    const dir = join(sessionsDir, project);
    let files: string[];
    try {
      if (!statSync(dir).isDirectory()) continue;
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".jsonl")) continue;
      const underscore = file.indexOf("_");
      if (underscore <= 0) continue;
      const sessionId = file.slice(underscore + 1, -".jsonl".length);
      if (!SESSION_ID_PATTERN.test(sessionId)) continue;
      const filePath = join(dir, file);
      let updatedAt: number;
      let size: number;
      try {
        const stat = statSync(filePath);
        updatedAt = stat.mtimeMs;
        size = stat.size;
      } catch {
        continue;
      }
      const cwd = transcriptHeadCwd(filePath, updatedAt, size);
      if (cwd === null || resolve(cwd) !== wanted) continue;
      candidates.push({ sessionId, cwd, updatedAt, size, filePath });
    }
  }
  candidates.sort((a, b) => b.updatedAt - a.updatedAt);
  return candidates.slice(0, WORKSPACE_SESSIONS_LIMIT).map((candidate) => {
    const headEntries = headEntriesCached(candidate.filePath, candidate.updatedAt, candidate.size);
    const entries = headEntries.some((entry) => entry.role === "user")
      ? headEntries
      : (readThreadEntries(sessionsDir, candidate.sessionId) ?? headEntries);
    const firstUser = entries?.find((entry) => entry.role === "user");
    const text = cleanPreviewText(firstUser?.text ?? "");
    const derived = (entries ?? []).reduce<string | null>((found, entry) => {
      if (found || entry.role !== "user") return found;
      return deriveSessionTitle(entry.text);
    }, null);
    return {
      sessionId: candidate.sessionId,
      name: transcriptSessionName(candidate.filePath, candidate.updatedAt, candidate.size) ?? derived ?? (basename(candidate.cwd) || candidate.sessionId),
      updatedAt: Math.floor(candidate.updatedAt),
      preview: text.length > MAX_PREVIEW_CHARS ? `${text.slice(0, MAX_PREVIEW_CHARS)}…` : text
    };
  });
}

/** Weak ETag over the raw response bytes (identity representation), enough for a 304. */
function etagOf(body: Buffer): string {
  return `W/"${createHash("sha1").update(body).digest("base64url")}"`;
}

/**
 * Send a body with conditional GET (ETag/If-None-Match), gzip when the client
 * accepts it, and Vary: Accept-Encoding. Bodies below 512 bytes skip gzip.
 */
function sendBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  contentType: string,
  body: string | Buffer,
  headers: Record<string, string> = {},
  allowGzip = true
): void {
  const buffer = typeof body === "string" ? Buffer.from(body) : body;
  const etag = etagOf(buffer);
  if (status === 200 && req.headers["if-none-match"] === etag) {
    res.writeHead(304, { etag, "cache-control": headers["cache-control"] ?? "no-cache" }).end();
    return;
  }
  const accept = String(req.headers["accept-encoding"] ?? "");
  const wantsGzip = allowGzip && shouldGzip(req, accept, buffer.length);
  const out = wantsGzip ? gzipSync(buffer) : buffer;
  const responseHeaders: Record<string, string> = {
    "content-type": contentType,
    etag,
    vary: "Accept-Encoding",
    ...headers,
    ...(wantsGzip ? { "content-encoding": "gzip", "content-length": String(out.length) } : {})
  };
  res.writeHead(status, responseHeaders).end(out);
}

function acceptsGzip(accept: string): boolean {
  let wildcard = false;
  for (const part of accept.split(",")) {
    const [coding, ...params] = part.trim().toLowerCase().split(";");
    if (coding !== "gzip" && coding !== "*") continue;
    let quality = 1;
    for (const param of params) {
      const [key, value] = param.trim().split("=");
      if (key === "q") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) quality = parsed;
      }
    }
    // An explicit gzip entry wins over a wildcard, including gzip;q=0.
    if (coding === "gzip") return quality > 0;
    if (quality > 0) wildcard = true;
  }
  return wildcard;
}

function shouldGzip(req: http.IncomingMessage, accept: string, length: number): boolean {
  return req.method === "GET" && length >= 512 && acceptsGzip(accept);
}

function sendJson(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {}
): void {
  sendBody(req, res, status, "application/json", body, headers);
}

function readBody(req: http.IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > maxBytes) {
        req.destroy();
        reject(new Error("body too large"));
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

/**
 * The daemon's HTTP surface.
 *
 * `/health` answers without a token so a supervisor can tell a stopped daemon
 * from a live one. Everything else requires the device token: session cwds and
 * pending approvals are not public, and `/publish` without auth would let any
 * local process invent sessions.
 */
export function createSyncServer(options: SyncServerOptions): http.Server {
  const { registry, token, webPush, quotaTracker } = options;
  const notifier = webPush ? createSessionNotifier({ send: (payload) => webPush.notify(payload) }) : null;
  const subagentCount = options.subagentCount ?? (() => 0);

  const inTestRunner = Boolean(process.env.NODE_TEST_CONTEXT);
  const defaultPresenceDir = inTestRunner ? undefined : defaultPresenceDirectory();
  const defaultSessionsDir = inTestRunner ? undefined : join(homedir(), ".pi", "agent", "sessions");

  const effectivePresenceDir =
    options.presenceDir ?? (process.env.PI_SYNC_PRESENCE_DIR?.trim() || defaultPresenceDir);
  const effectiveSessionsDir =
    options.sessionsDir ?? (process.env.PI_SYNC_SESSIONS_DIR?.trim() || defaultSessionsDir);
  const tokenUsage: TokenUsageAggregator | null = effectiveSessionsDir
    ? createTokenUsageAggregator({
        sessionsDir: effectiveSessionsDir,
        cachePath: join(homedir(), ".config", "pi-sync", "token-usage-cache.json"),
        ttlMs: 60_000
      })
    : null;
  if (tokenUsage) {
    // Precarga incremental en segundo plano al arrancar para evitar bloqueos en el primer GET.
    void tokenUsage.report().catch(() => undefined);
  }
  const fsRoot = options.fsRoot ?? homedir();
  const daemonHost = options.daemonHost?.trim() || resolveSyncConfig().hostLabel;
  let scheduleBroadcastRef: (() => void) | null = null;
  const sessionInbox = createSessionInbox({
    onChange: () => scheduleBroadcastRef?.()
  });
  const autoAnswerReversible = options.autoAnswerReversible !== false;
  const autoAnswerAudit: AutoAnswerAuditEntry[] = [];
  const handledAutoAnswers = new Set<string>();
  const recordAutoAnswer = (entry: AutoAnswerAuditEntry): void => {
    autoAnswerAudit.push(entry);
    if (autoAnswerAudit.length > AUTO_ANSWER_AUDIT_LIMIT) {
      autoAnswerAudit.splice(0, autoAnswerAudit.length - AUTO_ANSWER_AUDIT_LIMIT);
    }
    console.info(
      `[autoanswer] session=${entry.sessionId} approval=${entry.approvalId} summary=${JSON.stringify(entry.summary)} chosen=${JSON.stringify(entry.chosenText)}`
    );
  };

  // SSE clients: the aggregate is computed once per change and pushed to every
  // open stream, so the PWA no longer polls /sessions every 5 seconds.
  const eventClients = new Set<http.ServerResponse>();
  const quotaClients = new Set<http.ServerResponse>();
  const pluginClients = new Set<http.ServerResponse>();
  const pluginUpdater = options.pluginUpdater;
  const pendingMessages = options.pendingMessages;
  const clientErrorLog =
    options.clientErrorLog ??
    createClientErrorLog({
      ...(inTestRunner ? {} : { onRecord: (record) => console.warn(formatClientErrorLogLine(record)) })
    });
  const drainingSessions = new Set<string>();
  const drainPendingMessages = async (sessionId: string): Promise<void> => {
    if (!pendingMessages || drainingSessions.has(sessionId)) return;
    drainingSessions.add(sessionId);
    try {
      for (const item of pendingMessages.list(sessionId)) {
        const endpoint = registry.controlEndpoint(sessionId);
        if (sessionInbox.has(sessionId)) {
          const frame: ControlRequestFrame = {
            version: 1,
            kind: "control",
            id: randomUUID(),
            command: "send",
            text: item.message,
            ...(item.sender ? { sender: item.sender } : {})
          };
          await sessionInbox.dispatch(sessionId, frame);
        } else if (endpoint) {
          await forwardControl(endpoint, "send", {
            text: item.message,
            ...(item.sender ? { sender: item.sender } : {})
          });
        } else {
          break;
        }
        pendingMessages.remove(item.id);
      }
    } catch {
      // Leave undelivered messages persisted on disk for the next reconnect of this session.
    } finally {
      drainingSessions.delete(sessionId);
    }
  };
  const clientCleanups = new WeakMap<http.ServerResponse, () => void>();
  let lastBroadcastBody = "";
  let broadcastTimer: NodeJS.Timeout | null = null;
  let broadcastScheduled = false;
  let lastPingAt = 0;

  const dropEventClient = (client: http.ServerResponse): void => {
    const cleanup = clientCleanups.get(client);
    if (cleanup) {
      cleanup();
    } else {
      eventClients.delete(client);
    }
    client.destroy();
  };

  // Node's res.write() returns false whenever a chunk exceeds the 16KB
  // highWaterMark, even for perfectly healthy clients. Treating that as a
  // disconnect destroyed every SSE stream on the first large /sessions
  // broadcast (~536KB with PC sessions). Only drop a client whose buffered
  // bytes prove it is actually stalled; otherwise let Node buffer/drain.
  const writeSseFrame = (client: http.ServerResponse, frame: string): void => {
    try {
      if (client.writableLength > 1_048_576) {
        dropEventClient(client);
        return;
      }
      client.write(frame);
    } catch {
      dropEventClient(client);
    }
  };

  const quotaBody = (): string => JSON.stringify(quotaTracker ? quotaTracker.getSnapshot() : IDLE_QUOTA_SNAPSHOT);

  const broadcastQuota = (snapshot: QuotaSnapshot): void => {
    if (quotaClients.size === 0) return;
    const frame = `event: quota\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of quotaClients) {
      writeSseFrame(client, frame);
    }
  };

  const unsubscribeQuota = quotaTracker ? quotaTracker.subscribe(broadcastQuota) : null;

  const pluginsBody = (): string =>
    JSON.stringify(pluginUpdater ? pluginUpdater.getState() : IDLE_PLUGIN_UPDATE_STATE);

  const broadcastPlugins = (state: PluginUpdateState): void => {
    if (pluginClients.size === 0) return;
    const frame = `event: plugins\ndata: ${JSON.stringify(state)}\n\n`;
    for (const client of pluginClients) {
      writeSseFrame(client, frame);
    }
  };

  const unsubscribePlugins = pluginUpdater ? pluginUpdater.subscribe(broadcastPlugins) : null;

  const normalizeDirPath = (dir: string): string => {
    const trimmed = dir.trim();
    if (!trimmed) return "";
    return resolve(trimmed);
  };

  const homeAgentIds = new Set(readHomeAgentState(options.homeAgentFile).sessionIds);
  const refreshHomeAgentIds = (): void => {
    homeAgentIds.clear();
    for (const id of readHomeAgentState(options.homeAgentFile).sessionIds) homeAgentIds.add(id);
  };

  const sessionsBody = (): string => {
    // S1: la lista viva es exactamente lo publicado por las extensiones; ni
    // registros de presencia ni transcripts de disco entran aquí.
    const managedIds = new Set(options.sessionManager?.list().map((item) => item.sessionId) ?? []);
    const homeManagedIds = new Set(
      (options.sessionManager?.list() ?? [])
        .filter((item) => item.workspaceId === "home")
        .map((item) => item.sessionId)
    );
    const rawSessions = registry.aggregate().sessions.map((session) => ({
      ...session,
      ...(sessionInbox.has(session.sessionId) ? { reachable: true } : {}),
      ...(homeAgentIds.has(session.sessionId) || homeManagedIds.has(session.sessionId) ? { homeAgent: true } : {}),
      managed: session.isSubagent ? false : managedIds.has(session.sessionId)
    }));
    const liveParents = rawSessions.filter((s) => !s.isSubagent);
    const liveParentIds = new Set(liveParents.map((s) => s.sessionId));
    const activeSubagentTasks = rawSessions.some((s) => s.isSubagent && !s.parentSessionId)
      ? (options.listSubagents?.({ activeOnly: true }) ?? [])
      : [];

    const resolveParentForSubagent = (sub: (typeof rawSessions)[number]): string | undefined => {
      if (sub.parentSessionId && liveParentIds.has(sub.parentSessionId)) return sub.parentSessionId;
      const subCwd = normalizeDirPath(sub.cwd);
      // 1. Check active subagent task records whose parentSessionId is live in the same cwd.
      for (const task of activeSubagentTasks) {
        if (!task.parentSessionId || !liveParentIds.has(task.parentSessionId)) continue;
        const parent = liveParents.find((p) => p.sessionId === task.parentSessionId);
        if (parent && normalizeDirPath(parent.cwd) === subCwd) return parent.sessionId;
      }
      // 2. Fallback: live non-subagent session in the same cwd (prefer managed, then most recent).
      const sameCwdParents = liveParents.filter((p) => normalizeDirPath(p.cwd) === subCwd);
      if (sameCwdParents.length === 0) return sub.parentSessionId;
      sameCwdParents.sort((a, b) => {
        if (a.managed !== b.managed) return a.managed ? -1 : 1;
        return b.startedAt - a.startedAt;
      });
      return sameCwdParents[0]?.sessionId;
    };

    const sessions = rawSessions.map((session) => {
      if (!session.isSubagent) return session;
      const parentSessionId = resolveParentForSubagent(session);
      const thinkingLevel =
        session.thinkingLevel ??
        readLatestThinkingLevel(effectiveSessionsDir ?? join(homedir(), ".pi", "agent", "sessions"), session.sessionId);
      return {
        ...session,
        ...(parentSessionId ? { parentSessionId } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {})
      };
    });
    return JSON.stringify({ sessions, subagents: subagentCount(), daemonHost });
  };

  const broadcastSessions = (force = false): void => {
    if (eventClients.size === 0) return;
    const body = sessionsBody();
    if (!force && body === lastBroadcastBody) return;
    lastBroadcastBody = body;
    const frame = `event: sessions\ndata: ${body}\n\n`;
    for (const client of eventClients) {
      writeSseFrame(client, frame);
    }
  };

  const scheduleBroadcast = (): void => {
    if (broadcastScheduled || eventClients.size === 0) return;
    broadcastScheduled = true;
    setImmediate(() => {
      broadcastScheduled = false;
      broadcastSessions(true);
    });
  };
  scheduleBroadcastRef = scheduleBroadcast;

  const ensureBroadcastTimer = (): void => {
    if (broadcastTimer) return;
    broadcastTimer = setInterval(() => {
      if (eventClients.size === 0) {
        if (broadcastTimer) clearInterval(broadcastTimer);
        broadcastTimer = null;
        lastBroadcastBody = "";
        lastPingAt = 0;
        return;
      }
      registry.prune();
      broadcastSessions();
      const now = Date.now();
      if (now - lastPingAt >= 10_000) {
        lastPingAt = now;
        for (const client of eventClients) {
          writeSseFrame(client, ": ping\n\n");
        }
      }
    }, 1000);
    broadcastTimer.unref?.();
  };

  const handleAuthorizedRequest = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    path: string
  ): void => {
    if (path === "/inbox") {
      if (req.method !== "GET") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      const parsedInboxUrl = new URL(req.url ?? "/inbox", "http://127.0.0.1");
      const targetSessionId = parsedInboxUrl.searchParams.get("sessionId")?.trim() ?? "";
      if (!SESSION_ID_PATTERN.test(targetSessionId)) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_session_id" }));
        return;
      }
      sessionInbox.attach(targetSessionId, req, res);
      if (pendingMessages && pendingMessages.count(targetSessionId) > 0) {
        setImmediate(() => {
          void drainPendingMessages(targetSessionId);
        });
      }
      return;
    }

    if (path === "/inbox/ack") {
      readBody(req, 4 * 1024 * 1024).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (
            !isRecord(value) ||
            value.version !== 1 ||
            value.kind !== "control-result" ||
            typeof value.id !== "string" ||
            value.id.length === 0 ||
            typeof value.ok !== "boolean"
          ) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const rawThread = isRecord(value.thread) ? value.thread : null;
          const thread =
            rawThread && Array.isArray(rawThread.entries) && Array.isArray(rawThread.todos)
              ? {
                  entries: rawThread.entries,
                  todos: rawThread.todos,
                  ...(typeof rawThread.thinkingLevel === "string" && rawThread.thinkingLevel.length > 0
                    ? { thinkingLevel: rawThread.thinkingLevel }
                    : {})
                }
              : undefined;
          const frame: ControlResponseFrame = {
            version: 1,
            kind: "control-result",
            id: value.id,
            ok: value.ok,
            ...(typeof value.error === "string" ? { error: value.error } : {}),
            ...(thread ? { thread } : {})
          };
          sessionInbox.ack(frame);
          res.writeHead(204).end();
        },
        () => {
          res.writeHead(400).end("Bad Request");
        }
      );
      return;
    }

    if (path === "/events") {
      if (req.method !== "GET") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no"
      });
      res.write("retry: 3000\n\n");
      eventClients.add(res);
      const parsedEventsUrl = new URL(req.url ?? "/events", "http://127.0.0.1");
      const wantsQuota = parsedEventsUrl.searchParams.get("quota") === "1";
      const wantsPlugins = parsedEventsUrl.searchParams.get("plugins") === "1";
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        eventClients.delete(res);
        pluginClients.delete(res);
        if (quotaClients.delete(res)) {
          quotaTracker?.removeSubscriber();
        }
      };
      clientCleanups.set(res, cleanup);
      // Only the new client gets this snapshot; the shared deduplication
      // watermark stays untouched so the next timer still broadcasts changes
      // to clients that were already connected.
      res.write(`event: sessions\ndata: ${sessionsBody()}\n\n`);
      // Legacy PWA bundles ignore SSE event names and pass every data frame
      // to applySessions, so quota and plugins events are strictly opt-in.
      if (quotaTracker && wantsQuota) {
        quotaClients.add(res);
        quotaTracker.addSubscriber();
        res.write(`event: quota\ndata: ${quotaBody()}\n\n`);
      }
      if (pluginUpdater && wantsPlugins) {
        pluginClients.add(res);
        res.write(`event: plugins\ndata: ${pluginsBody()}\n\n`);
      }
      ensureBroadcastTimer();
      req.on("close", cleanup);
      req.on("error", cleanup);
      return;
    }

    if (path === "/sessions") {
      sendJson(req, res, 200, sessionsBody(), { "cache-control": "no-cache" });
      return;
    }

    if (path === "/quota") {
      sendJson(req, res, 200, quotaBody(), { "cache-control": "no-cache" });
      return;
    }

    if (path === "/token-usage") {
      if (req.method !== "GET") { res.writeHead(405).end("Method Not Allowed"); return; }
      if (!tokenUsage) {
        sendJson(req, res, 503, JSON.stringify({ error: "token_usage_unavailable" }));
        return;
      }
      const force =
        req.headers["x-token-usage-refresh"] === "1" ||
        new URL(req.url ?? "/token-usage", "http://127.0.0.1").searchParams.get("force") === "1";
      void tokenUsage.report({ force }).then(
        (report) => {
          if (res.writableEnded || res.destroyed) return;
          sendJson(req, res, 200, JSON.stringify(report), { "cache-control": "no-cache" });
        },
        () => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "token_usage_failed" }));
        }
      );
      return;
    }

    if (path === "/client-errors") {
      if (req.method === "GET") {
        const url = new URL(req.url ?? "/client-errors", "http://127.0.0.1");
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
        const sessionId = url.searchParams.get("sessionId") ?? undefined;
        const kindParam = url.searchParams.get("kind");
        const kind = kindParam ? parseClientErrorKind(kindParam) : null;
        if (kindParam && !kind) {
          sendJson(req, res, 400, JSON.stringify({ error: "invalid_kind" }), { "cache-control": "no-store" });
          return;
        }
        const errors = clientErrorLog.list({
          ...(limit && Number.isFinite(limit) ? { limit } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(kind ? { kind } : {})
        });
        sendJson(req, res, 200, JSON.stringify({ errors }), { "cache-control": "no-store" });
        return;
      }
      if (req.method === "POST") {
        readBody(req, 16_384).then(
          (text) => {
            let value: unknown;
            try {
              value = JSON.parse(text);
            } catch {
              res.writeHead(400).end("Bad Request");
              return;
            }
            const userAgent = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined;
            const recorded = clientErrorLog.record(value, userAgent);
            if (!recorded) {
              res.writeHead(400).end("Bad Request");
              return;
            }
            sendJson(req, res, 201, JSON.stringify({ id: recorded.id, receivedAt: recorded.receivedAt }), {
              "cache-control": "no-store"
            });
          },
          () => {
            res.writeHead(400).end("Bad Request");
          }
        );
        return;
      }
      res.writeHead(405).end("Method Not Allowed");
      return;
    }

    if (path.startsWith("/browser/")) {
      const reply = (status: number, body: unknown) =>
        sendJson(req, res, status, JSON.stringify(body), { "cache-control": "no-store" });
      const bridge = options.browserBridge;
      const sub = path.slice("/browser/".length);
      if (sub === "status" && req.method === "GET") {
        if (!bridge) {
          reply(200, {
            state: { kind: "disabled" },
            viewport: { width: 1280, height: 800 },
            updatedAt: Date.now()
          });
          return;
        }
        reply(200, bridge.getStatus());
        return;
      }
      if (!bridge || !bridge.enabled) {
        reply(503, { error: "browser_not_configured" });
        return;
      }
      if (sub === "stream" && req.method === "GET") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-store",
          connection: "keep-alive",
          "x-accel-buffering": "no"
        });
        // Bounded backpressure state: coalesce frames/status while the socket
        // buffer is full so a slow client cannot grow daemon memory unbounded.
        type StreamWriteState =
          | { kind: "ready" }
          | { kind: "draining"; latestStatus: string | null; latestFrame: string | null };
        let writeState: StreamWriteState = { kind: "ready" };
        const flushNext = () => {
          if (res.writableEnded || res.destroyed || writeState.kind !== "draining") return;
          const nextStatus = writeState.latestStatus;
          const nextFrame = writeState.latestFrame;
          writeState = { kind: "ready" };
          if (nextStatus && !res.write(nextStatus)) {
            writeState = { kind: "draining", latestStatus: null, latestFrame: nextFrame };
            res.once("drain", flushNext);
            return;
          }
          if (nextFrame && !res.write(nextFrame)) {
            writeState = { kind: "draining", latestStatus: null, latestFrame: null };
            res.once("drain", flushNext);
          }
        };
        const enqueueEvent = (kind: "status" | "frame", payload: string) => {
          if (res.writableEnded || res.destroyed) return;
          switch (writeState.kind) {
            case "draining":
              if (kind === "status") {
                writeState.latestStatus = payload;
              } else {
                writeState.latestFrame = payload;
              }
              return;
            case "ready":
              if (!res.write(payload)) {
                writeState = { kind: "draining", latestStatus: null, latestFrame: null };
                res.once("drain", flushNext);
              }
              return;
          }
        };
        const unsubscribe = bridge.subscribe((event) => {
          if (event.type === "status") {
            enqueueEvent("status", `event: status\ndata: ${JSON.stringify(event.status)}\n\n`);
          } else {
            enqueueEvent("frame", `event: frame\ndata: ${JSON.stringify(event)}\n\n`);
          }
        });
        const keepalive = setInterval(() => {
          if (!res.writableEnded && !res.destroyed && writeState.kind === "ready") {
            res.write(": keepalive\n\n");
          }
        }, 20_000);
        keepalive.unref();
        const cleanup = () => {
          clearInterval(keepalive);
          res.removeListener("drain", flushNext);
          unsubscribe();
        };
        req.once("close", cleanup);
        res.once("close", cleanup);
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      const handleBrowserError = (error: unknown) => {
        if (error instanceof BrowserBridgeError) {
          reply(error.statusCode, { error: error.code, message: error.message });
          return;
        }
        reply(502, {
          error: "browser_error",
          message: error instanceof Error ? error.message : "Browser command failed"
        });
      };
      readBody(req, 32_768).then(
        async (text) => {
          let payload: unknown;
          try {
            payload = text.trim() ? JSON.parse(text) : {};
          } catch {
            reply(400, { error: "invalid_json" });
            return;
          }
          if (!isRecord(payload)) {
            reply(400, { error: "invalid_payload" });
            return;
          }
          try {
            if (sub === "navigate") {
              const kind = payload.kind;
              let action: BrowserNavigateAction;
              if (kind === "goto" && typeof payload.url === "string") {
                action = { kind: "goto", url: payload.url };
              } else if (kind === "back" || kind === "forward" || kind === "reload") {
                action = { kind };
              } else {
                reply(400, { error: "invalid_navigate_action" });
                return;
              }
              reply(200, await bridge.navigate(action));
              return;
            }
            if (sub === "input") {
              const kind = payload.kind;
              let input: BrowserInputEvent;
              if (
                kind === "mouse" &&
                (payload.eventType === "mousePressed" ||
                  payload.eventType === "mouseReleased" ||
                  payload.eventType === "mouseMoved") &&
                typeof payload.x === "number" &&
                typeof payload.y === "number"
              ) {
                input = {
                  kind: "mouse",
                  eventType: payload.eventType,
                  x: payload.x,
                  y: payload.y,
                  ...(payload.button === "left" || payload.button === "middle" || payload.button === "right"
                    ? { button: payload.button }
                    : {}),
                  ...(typeof payload.clickCount === "number" ? { clickCount: payload.clickCount } : {})
                };
              } else if (
                kind === "wheel" &&
                typeof payload.x === "number" &&
                typeof payload.y === "number" &&
                typeof payload.deltaX === "number" &&
                typeof payload.deltaY === "number"
              ) {
                input = {
                  kind: "wheel",
                  x: payload.x,
                  y: payload.y,
                  deltaX: payload.deltaX,
                  deltaY: payload.deltaY
                };
              } else if (
                kind === "key" &&
                (payload.eventType === "keyDown" || payload.eventType === "keyUp") &&
                typeof payload.key === "string"
              ) {
                input = {
                  kind: "key",
                  eventType: payload.eventType,
                  key: payload.key,
                  ...(typeof payload.code === "string" ? { code: payload.code } : {}),
                  ...(typeof payload.text === "string" ? { text: payload.text } : {}),
                  ...(typeof payload.modifiers === "number" ? { modifiers: payload.modifiers } : {})
                };
              } else if (kind === "text" && typeof payload.text === "string") {
                input = { kind: "text", text: payload.text };
              } else {
                reply(400, { error: "invalid_input_event" });
                return;
              }
              await bridge.dispatchInput(input);
              reply(200, { ok: true });
              return;
            }
            if (sub === "viewport") {
              if (typeof payload.width !== "number" || typeof payload.height !== "number") {
                reply(400, { error: "invalid_viewport" });
                return;
              }
              reply(200, await bridge.setViewport({ width: payload.width, height: payload.height }));
              return;
            }
            if (sub === "tabs") {
              const kind = payload.kind;
              let action: BrowserTabAction;
              if (kind === "new") {
                action = {
                  kind: "new",
                  ...(typeof payload.url === "string" ? { url: payload.url } : {})
                };
              } else if ((kind === "select" || kind === "close") && typeof payload.targetId === "string") {
                action = { kind, targetId: payload.targetId };
              } else {
                reply(400, { error: "invalid_tab_action" });
                return;
              }
              reply(200, await bridge.manageTab(action));
              return;
            }
            reply(404, { error: "not_found" });
          } catch (error) {
            handleBrowserError(error);
          }
        },
        () => {
          reply(400, { error: "bad_request" });
        }
      );
      return;
    }

    if (path.startsWith("/engram/")) {
      const reply = (status: number, body: unknown) =>
        sendJson(req, res, status, JSON.stringify(body), { "cache-control": "no-store" });
      if (!options.engramReader) {
        reply(503, { error: "engram_not_configured" });
        return;
      }
      const sub = path.slice("/engram/".length);
      const url = new URL(req.url ?? path, "http://127.0.0.1");
      const projectParam = url.searchParams.has("project") ? url.searchParams.get("project") : null;
      try {
        if (sub === "meta") {
          reply(200, options.engramReader.getMeta());
          return;
        }
        if (sub === "stats") {
          reply(200, options.engramReader.getStats(projectParam));
          return;
        }
        if (sub === "observations") {
          const type = url.searchParams.get("type") ?? undefined;
          const q = url.searchParams.get("q") ?? undefined;
          const limitRaw = url.searchParams.get("limit");
          const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
          reply(
            200,
            options.engramReader.listObservations({
              project: projectParam,
              type,
              q,
              ...(limit && Number.isFinite(limit) ? { limit } : {})
            })
          );
          return;
        }
        if (sub.startsWith("observations/")) {
          const idRaw = sub.slice("observations/".length);
          if (!/^\d+$/.test(idRaw)) {
            reply(400, { error: "invalid_observation_id" });
            return;
          }
          const detail = options.engramReader.getObservation(Number(idRaw));
          if (!detail) {
            reply(404, { error: "not_found" });
            return;
          }
          reply(200, detail);
          return;
        }
        if (sub === "sessions") {
          const limitRaw = url.searchParams.get("limit");
          const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
          reply(
            200,
            options.engramReader.listSessions({
              project: projectParam,
              ...(limit && Number.isFinite(limit) ? { limit } : {})
            })
          );
          return;
        }
        if (sub === "graph") {
          reply(200, options.engramReader.getGraph(projectParam));
          return;
        }
        reply(404, { error: "not_found" });
        return;
      } catch (err) {
        if (err instanceof EngramUnavailableError) {
          reply(503, { error: err.code, message: err.message, dbPath: err.dbPath });
          return;
        }
        reply(500, { error: "engram_read_failed", message: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    if (path === "/quota/refresh") {
      const resultPromise = quotaTracker ? quotaTracker.refresh() : Promise.resolve(IDLE_QUOTA_SNAPSHOT);
      void resultPromise.then(
        (snapshot) => {
          if (res.writableEnded || res.destroyed) return;
          sendJson(req, res, 200, JSON.stringify(snapshot), { "cache-control": "no-cache" });
        },
        () => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "quota_refresh_failed" }));
        }
      );
      return;
    }

    if (path === "/plugins/status") {
      if (req.method !== "GET") { res.writeHead(405).end("Method Not Allowed"); return; }
      sendJson(req, res, 200, pluginsBody(), { "cache-control": "no-cache" });
      return;
    }

    if (path === "/plugins/check") {
      if (req.method !== "POST") { res.writeHead(405).end("Method Not Allowed"); return; }
      if (pluginUpdater?.isUpdating()) {
        res.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error: "updating_plugins" }));
        return;
      }
      const resultPromise = pluginUpdater ? pluginUpdater.checkNow() : Promise.resolve(IDLE_PLUGIN_UPDATE_STATE);
      void resultPromise.then(
        (state) => {
          if (res.writableEnded || res.destroyed) return;
          sendJson(req, res, 200, JSON.stringify(state), { "cache-control": "no-cache" });
        },
        () => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "plugin_check_failed" }));
        }
      );
      return;
    }

    if (path === "/plugins/update") {
      if (req.method !== "POST") { res.writeHead(405).end("Method Not Allowed"); return; }
      if (!pluginUpdater) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_configured" }));
        return;
      }
      if (pluginUpdater.isUpdating()) {
        res.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error: "updating_plugins" }));
        return;
      }
      void pluginUpdater.applyUpdates().catch(() => undefined);
      sendJson(req, res, 202, pluginsBody(), { "cache-control": "no-cache" });
      return;
    }

    if (path === "/push/public-key") {
      if (req.method !== "GET") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      if (!webPush) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "push_not_configured" }));
        return;
      }
      sendJson(req, res, 200, JSON.stringify({ publicKey: webPush.publicKey }), { "cache-control": "no-cache" });
      return;
    }

    if (path === "/push/subscribe") {
      if (req.method !== "POST") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      if (!webPush) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "push_not_configured" }));
        return;
      }
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_json" }));
            return;
          }
          const valid = validatePushSubscription(value);
          if (!valid) {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_subscription" }));
            return;
          }
          try {
            webPush.store.upsert(valid);
          } catch {
            res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "push_store_failed" }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, count: webPush.store.list().length }));
        },
        () => {
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "bad_body" }));
        }
      );
      return;
    }

    if (path === "/push/unsubscribe") {
      if (req.method !== "POST") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      if (!webPush) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "push_not_configured" }));
        return;
      }
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_json" }));
            return;
          }
          if (!isRecord(value) || typeof value.endpoint !== "string" || !value.endpoint.trim()) {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_endpoint" }));
            return;
          }
          try {
            webPush.store.remove(value.endpoint.trim());
          } catch {
            res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "push_store_failed" }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
        },
        () => {
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "bad_body" }));
        }
      );
      return;
    }

    if (path === "/files") {
      // Fuentes @ (T4): nombres del proyecto de UNA sesión, siempre dentro
      // de su cwd. La contención se verifica dos veces —léxica y con
      // realpath— para que ni `../`, ni absolutos, ni symlinks que escapan
      // puedan listar fuera del proyecto (R3).
      const query = new URL(req.url ?? "/", "http://localhost").searchParams;
      const sessionId = query.get("sessionId") ?? "";
      if (!sessionId) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "missing_session" }));
        return;
      }
      const cwd = registry.cwdOf(sessionId);
      if (cwd === null) {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
        return;
      }
      let cwdReal: string;
      try {
        cwdReal = realpathSync(cwd);
      } catch {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "cwd_unavailable" }));
        return;
      }
      const requested = query.get("path") ?? "";
      if (requested.length > 1024 || isAbsolute(requested)) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "outside_project" }));
        return;
      }
      const within = (target: string): boolean =>
        target === cwdReal || target.startsWith(cwdReal + sep);
      const candidate = resolve(cwdReal, requested);
      if (!within(candidate)) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "outside_project" }));
        return;
      }
      let targetReal: string;
      try {
        targetReal = realpathSync(candidate);
      } catch {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
        return;
      }
      if (!within(targetReal)) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "outside_project" }));
        return;
      }
      const toPosix = (value: string): string => value.split(sep).join("/");
      const relOf = (target: string): string => toPosix(relative(cwdReal, target));
      interface FileEntry { name: string; path: string; type: "dir" | "file" }
      const skipped = new Set([".git", "node_modules"]);
      let entries: FileEntry[] = [];
      try {
        const stat = statSync(targetReal);
        if (stat.isFile()) {
          const rel = relOf(targetReal);
          entries = [{ name: basename(rel), path: rel, type: "file" }];
        } else if (stat.isDirectory()) {
          const found: FileEntry[] = [];
          for (const dirent of readdirSync(targetReal, { withFileTypes: true })) {
            if (skipped.has(dirent.name)) continue;
            const lexical = resolve(targetReal, dirent.name);
            let real: string;
            try {
              real = realpathSync(lexical);
            } catch {
              continue;
            }
            if (!within(real)) continue;
            let kind: "dir" | "file";
            try {
              const entryStat = statSync(real);
              if (entryStat.isDirectory()) kind = "dir";
              else if (entryStat.isFile()) kind = "file";
              else continue;
            } catch {
              continue;
            }
            found.push({ name: dirent.name, path: relOf(lexical), type: kind });
          }
          found.sort((a, b) =>
            a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1
          );
          entries = found.slice(0, 200);
        }
      } catch {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ sessionId, path: relOf(targetReal), entries }));
      return;
    }

    if (path === "/subagents") {
      const query = new URL(req.url ?? "/", "http://localhost").searchParams;
      const sessionId = query.get("sessionId") ?? undefined;
      const activeOnly = query.get("active") === "true";
      const limitRaw = query.get("limit");
      const parsedLimit = limitRaw !== null ? Number(limitRaw) : undefined;
      const limit = parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined;
      const subagents = options.listSubagents
        ? options.listSubagents({
            ...(limit !== undefined ? { limit } : {}),
            ...(sessionId ? { parentSessionId: sessionId } : {}),
            ...(activeOnly ? { activeOnly: true } : {})
          })
        : [];
      sendJson(req, res, 200, JSON.stringify({ subagents }), { "cache-control": "no-cache" });
      return;
    }

    if (path === "/folders") {
      if (req.method !== "GET") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      const query = new URL(req.url ?? "/", "http://localhost").searchParams;
      const requested = query.get("path") ?? undefined;
      if (requested !== undefined && requested.length > 1024) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_path" }));
        return;
      }
      try {
        sendJson(req, res, 200, JSON.stringify(listFolders({ root: fsRoot, ...(requested !== undefined ? { path: requested } : {}) })), { "cache-control": "no-cache" });
      } catch (error) {
        if (error instanceof FolderListError) {
          const status = error.code === "outside_root" ? 403 : error.code === "not_directory" ? 400 : 404;
          res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: error.code }));
          return;
        }
        res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "io_error" }));
      }
      return;
    }

    if (path === "/workspaces" || path.startsWith("/workspaces/")) {
      const store = options.workspaces;
      const manager = options.sessionManager;
      if (!store || !manager) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_configured" }));
        return;
      }
      if (path === "/workspaces") {
        if (req.method === "GET") {
          sendJson(req, res, 200, JSON.stringify({ workspaces: store.list() }), { "cache-control": "no-cache" });
          return;
        }
        if (req.method === "POST") {
          readBody(req).then(
            (text) => {
              let value: unknown;
              try {
                value = JSON.parse(text);
              } catch {
                res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_json" }));
                return;
              }
              if (!isRecord(value) || typeof value.path !== "string" || value.path.trim().length === 0 || value.path.length > 1024) {
                res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "missing_path" }));
                return;
              }
              const dir = resolve(value.path.trim());
              let isDirectory = false;
              try {
                isDirectory = statSync(dir).isDirectory();
              } catch {
                isDirectory = false;
              }
              if (!isDirectory || !isGitDirectory(dir)) {
                res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_git_directory" }));
                return;
              }
              const isNew = !store.list().some((workspace) => workspace.path === dir);
              let workspace: WorkspaceRecord;
              try {
                workspace = store.add(dir);
              } catch {
                res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "persist_failed" }));
                return;
              }
              sendJson(req, res, isNew ? 201 : 200, JSON.stringify({ workspace }));
            },
            () => {
              res.writeHead(400).end("Bad Request");
            }
          );
          return;
        }
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      const rest = path.slice("/workspaces/".length);
      if (req.method === "GET" && rest.endsWith("/git")) {
        let id: string;
        try {
          id = decodeURIComponent(rest.slice(0, -"/git".length));
        } catch {
          res.writeHead(400).end("Bad Request");
          return;
        }
        const workspace = store.get(id);
        if (!workspace) {
          res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
          return;
        }
        inspectWorkspaceGit(workspace).then(
          (snapshot) => {
            sendJson(req, res, 200, JSON.stringify(snapshot), { "cache-control": "no-cache" });
          },
          (error: unknown) => {
            if (error instanceof WorkspaceGitError && error.code === "not_git_repo") {
              res.writeHead(422, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_git_repo" }));
              return;
            }
            res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "git_failed" }));
          }
        );
        return;
      }
      if (req.method === "GET" && rest.endsWith("/files")) {
        let id: string;
        try {
          id = decodeURIComponent(rest.slice(0, -"/files".length));
        } catch {
          res.writeHead(400).end("Bad Request");
          return;
        }
        const workspace = store.get(id);
        if (!workspace) {
          res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
          return;
        }
        const prefixParam = new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("prefix");
        listWorkspaceFiles(workspace.path, prefixParam ?? undefined).then(
          (files) => {
            sendJson(req, res, 200, JSON.stringify({ files }), { "cache-control": "no-cache" });
          },
          (error: unknown) => {
            if (error instanceof WorkspaceFileError) {
              const status = error.code === "invalid_path" ? 400 : 404;
              res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: error.code }));
              return;
            }
            res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "io_error" }));
          }
        );
        return;
      }
      if (req.method === "GET" && rest.endsWith("/file")) {
        let id: string;
        try {
          id = decodeURIComponent(rest.slice(0, -"/file".length));
        } catch {
          res.writeHead(400).end("Bad Request");
          return;
        }
        const workspace = store.get(id);
        if (!workspace) {
          res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
          return;
        }
        const requested = new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("path") ?? "";
        try {
          const file = readWorkspaceTextFile(workspace.path, requested);
          sendJson(req, res, 200, JSON.stringify(file), { "cache-control": "no-cache" });
        } catch (error) {
          if (error instanceof WorkspaceFileError) {
            const status =
              error.code === "invalid_path" ? 400 : error.code === "not_found" || error.code === "not_file" ? 404 : error.code === "too_large" ? 413 : 422;
            res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: error.code }));
            return;
          }
          res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "io_error" }));
        }
        return;
      }
      if (req.method === "GET" && rest.endsWith("/sessions")) {
        let id: string;
        try {
          id = decodeURIComponent(rest.slice(0, -"/sessions".length));
        } catch {
          res.writeHead(400).end("Bad Request");
          return;
        }
        const workspace = store.get(id);
        if (!workspace) {
          res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
          return;
        }
        const sessionsDir = effectiveSessionsDir ?? join(homedir(), ".pi", "agent", "sessions");
        sendJson(req, res, 200, JSON.stringify({ sessions: listWorkspaceSessions(sessionsDir, workspace.path) }), { "cache-control": "no-cache" });
        return;
      }
      if (req.method === "POST" && rest === "reorder") {
        readBody(req).then(
          (text) => {
            let value: unknown;
            try {
              value = JSON.parse(text);
            } catch {
              res.writeHead(400).end("Bad Request");
              return;
            }
            if (
              !isRecord(value) ||
              !Array.isArray(value.ids) ||
              value.ids.length === 0 ||
              value.ids.length > store.list().length ||
              !value.ids.every((id) => typeof id === "string" && id.length > 0)
            ) {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_ids" }));
              return;
            }
            let reordered: boolean;
            try {
              reordered = store.reorder(value.ids);
            } catch {
              res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "persist_failed" }));
              return;
            }
            if (!reordered) {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_ids" }));
              return;
            }
            sendJson(req, res, 200, JSON.stringify({ workspaces: store.list() }));
          },
          () => {
            res.writeHead(400).end("Bad Request");
          }
        );
        return;
      }
      if (req.method === "DELETE") {
        let id: string;
        try {
          id = decodeURIComponent(rest);
        } catch {
          res.writeHead(400).end("Bad Request");
          return;
        }
        const targetWorkspace = store.get(id);
        const targetPath = targetWorkspace ? normalizeDirPath(targetWorkspace.path) : "";
        const hasLiveRegistrySession =
          targetPath !== "" &&
          registry.aggregate().sessions.some((session) => normalizeDirPath(session.cwd) === targetPath);
        if (manager.list().some((session) => session.workspaceId === id) || hasLiveRegistrySession) {
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "session_live" }));
          return;
        }
        let removed: WorkspaceRecord | undefined;
        try {
          removed = store.remove(id);
        } catch {
          res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "persist_failed" }));
          return;
        }
        if (!removed) {
          res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
          return;
        }
        res.writeHead(204).end();
        return;
      }
      res.writeHead(405).end("Method Not Allowed");
      return;
    }

    if (path === "/sessions/start" || path === "/sessions/stop") {
      const store = options.workspaces;
      const manager = options.sessionManager;
      if (!store || !manager) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_configured" }));
        return;
      }
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_json" }));
            return;
          }
          if (!isRecord(value)) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (path === "/sessions/stop") {
            if (typeof value.sessionId !== "string" || value.sessionId.length === 0 || value.sessionId.length > 128) {
              res.writeHead(400).end("Bad Request");
              return;
            }
            const wanted = value.sessionId;
            const isManaged = manager.list().some((session) => session.sessionId === wanted);
            if (!isManaged && registry.has(wanted)) {
              res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_managed" }));
              return;
            }
            manager.stop(wanted).then(
              () => {
                registry.retire(wanted);
                broadcastSessions();
                res.writeHead(204).end();
              },
              (error: unknown) => {
                if (error instanceof SessionManagerError && error.code === "not_found") {
                  res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
                  return;
                }
                res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "stop_failed" }));
              }
            );
            return;
          }
          if (pluginUpdater?.isUpdating()) {
            res
              .writeHead(409, { "content-type": "application/json" })
              .end(
                JSON.stringify({
                  error: "updating_plugins",
                  message: "Pi está actualizando plugins; intenta de nuevo en unos segundos."
                })
              );
            return;
          }
          if (typeof value.workspaceId !== "string" || value.workspaceId.length === 0) {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "missing_workspace" }));
            return;
          }
          if (value.resumeSessionId !== undefined && (typeof value.resumeSessionId !== "string" || value.resumeSessionId.length === 0)) {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_resume" }));
            return;
          }
          const workspace = store.get(value.workspaceId);
          if (!workspace) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          if (
            typeof value.resumeSessionId === "string" &&
            (registry.has(value.resumeSessionId) ||
              manager.list().some((session) => session.sessionId === value.resumeSessionId))
          ) {
            res.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error: "already_open" }));
            return;
          }
          manager.start({
            workspaceId: value.workspaceId,
            path: workspace.path,
            ...(typeof value.resumeSessionId === "string" ? { resumeSessionId: value.resumeSessionId } : {})
          }).then(
            (result) => {
              sendJson(req, res, 200, JSON.stringify(result));
            },
            (error: unknown) => {
              if (error instanceof SessionManagerError) {
                const status = error.code === "conflict" ? 409 : error.code === "not_found" ? 404 : 500;
                res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: error.code }));
                return;
              }
              res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "spawn_failed" }));
            }
          );
        },
        () => {
          res.writeHead(400).end("Bad Request");
        }
      );
      return;
    }

    if (path === "/home-agent" || path === "/home-agent/start" || path === "/home-agent/mode") {
      const manager = options.sessionManager;
      if (!manager) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_configured" }));
        return;
      }
      const homeState = readHomeAgentState(options.homeAgentFile);
      const isHomeLive = (id: string): boolean => manager.list().some((session) => session.sessionId === id);
      if (path === "/home-agent") {
        // Offline conversations must still appear as recent conversations in
        // Inicio: enrich each persisted id with its transcript name/date so
        // the PWA can list (and resume) sessions that are not live.
        const homeSessionsDir = effectiveSessionsDir ?? join(homedir(), ".pi", "agent", "sessions");
        let metaById = new Map<string, { name: string; updatedAt: number }>();
        try {
          metaById = new Map(
            listWorkspaceSessions(homeSessionsDir, homedir()).map((item) => [
              item.sessionId,
              { name: item.name, updatedAt: item.updatedAt }
            ])
          );
        } catch {
          metaById = new Map();
        }
        sendJson(
          req,
          res,
          200,
          JSON.stringify({
            sessionId: homeState.latest,
            live: homeState.latest !== null && isHomeLive(homeState.latest),
            conversations: homeState.sessionIds.map((sessionId) => {
              const meta = metaById.get(sessionId);
              return {
                sessionId,
                live: isHomeLive(sessionId),
                name: meta?.name ?? "Conversación anterior",
                updatedAt: meta?.updatedAt ?? 0,
                mode: homeSessionMode(homeState, sessionId)
              };
            })
          })
        );
        return;
      }
      if (path === "/home-agent/mode") {
        if (req.method !== "POST") {
          res.writeHead(405).end("Method Not Allowed");
          return;
        }
        readBody(req).then(
          (text) => {
            let value: unknown = {};
            try {
              value = text.trim() ? JSON.parse(text) : {};
            } catch {
              res.writeHead(400).end("Bad Request");
              return;
            }
            const modeSessionId =
              isRecord(value) && typeof value.sessionId === "string" ? value.sessionId : null;
            const mode =
              isRecord(value) && (value.mode === "persistent" || value.mode === "close-on-switch")
                ? value.mode
                : null;
            if (!modeSessionId || !mode) {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_mode" }));
              return;
            }
            if (!homeState.sessionIds.includes(modeSessionId)) {
              res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
              return;
            }
            writeHomeAgentState(options.homeAgentFile, {
              latest: homeState.latest,
              sessionIds: homeState.sessionIds,
              modes: { ...homeState.modes, [modeSessionId]: mode }
            });
            sendJson(req, res, 200, JSON.stringify({ sessionId: modeSessionId, mode }));
          },
          () => {
            res.writeHead(400).end("Bad Request");
          }
        );
        return;
      }
      readBody(req).then(
        (text) => {
          let value: unknown = {};
          if (text.trim().length > 0) {
            try {
              value = JSON.parse(text);
            } catch {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_json" }));
              return;
            }
          }
          const fresh = isRecord(value) && value.fresh === true;
          const requestedId =
            isRecord(value) && typeof value.resumeSessionId === "string" && value.resumeSessionId.length > 0
              ? value.resumeSessionId
              : null;
          if (requestedId && !homeState.sessionIds.includes(requestedId)) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          const targetId = fresh ? null : (requestedId ?? homeState.latest);
          if (targetId && isHomeLive(targetId)) {
            if (homeState.latest !== targetId) {
              writeHomeAgentState(options.homeAgentFile, {
                latest: targetId,
                sessionIds: homeState.sessionIds,
                modes: homeState.modes
              });
              refreshHomeAgentIds();
            }
            sendJson(
              req,
              res,
              200,
              JSON.stringify({ sessionId: targetId, workspaceId: "home", mode: "resume" })
            );
            return;
          }
          if (pluginUpdater?.isUpdating()) {
            res
              .writeHead(409, { "content-type": "application/json" })
              .end(
                JSON.stringify({
                  error: "updating_plugins",
                  message: "Pi está actualizando plugins; intenta de nuevo en unos segundos."
                })
              );
            return;
          }
          manager
            .start({
              workspaceId: "home",
              path: homedir(),
              ...(targetId ? { resumeSessionId: targetId } : {})
            })
            .then(
              (result) => {
                writeHomeAgentState(options.homeAgentFile, {
                  latest: result.sessionId,
                  sessionIds: [
                    result.sessionId,
                    ...homeState.sessionIds.filter((id) => id !== result.sessionId)
                  ].slice(0, 50),
                  modes: {
                    ...homeState.modes,
                    [result.sessionId]: homeState.modes[result.sessionId] ?? "persistent"
                  }
                });
                refreshHomeAgentIds();
                sendJson(req, res, 200, JSON.stringify(result));
              },
              (error: unknown) => {
                if (error instanceof SessionManagerError) {
                  const status = error.code === "conflict" ? 409 : error.code === "not_found" ? 404 : 500;
                  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: error.code }));
                  return;
                }
                res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "spawn_failed" }));
              }
            );
        },
        () => {
          res.writeHead(400).end("Bad Request");
        }
      );
      return;
    }

    const isRemoteSession = (targetId: string): boolean => {
      const host = registry.hostOf(targetId);
      return Boolean(host && host !== daemonHost);
    };

    if (path === "/thread") {
      const query = new URL(req.url ?? "/", "http://localhost").searchParams;
      const sessionId = query.get("sessionId") ?? "";
      if (!sessionId) {
        res.writeHead(400).end("Bad Request");
        return;
      }
      const sessionsDir = options.sessionsDir ?? join(homedir(), ".pi", "agent", "sessions");
      const sinceParam = query.get("since") ?? undefined;
      if (isRemoteSession(sessionId)) {
        const appendLivePartial = (entries: unknown[]): void => {
          const partial = registry.getLivePartial?.(sessionId);
          if (!partial || !partial.text) return;
          const session = registry.aggregate().sessions.find((s) => s.sessionId === sessionId);
          const isExplicitlyIdle = session && (session.activity === "idle" || session.activity === "error");
          const lastEntry = entries.length > 0
            ? (entries[entries.length - 1] as { role?: unknown; text?: unknown })
            : null;
          const alreadyCommitted = lastEntry && lastEntry.role === "assistant" && lastEntry.text === partial.text;
          const hasLaterComplete = entries.some((entry) => {
            const timestamp = isRecord(entry) && typeof entry.timestamp === "string" ? entry.timestamp : "";
            const entryTime = Date.parse(timestamp);
            return Number.isFinite(entryTime) && entryTime >= partial.updatedAtMs;
          });
          if (!isExplicitlyIdle && !alreadyCommitted && !hasLaterComplete) {
            entries.push({ id: `live-${sessionId}`, role: "assistant", text: partial.text, partial: true });
          }
        };
        const respondDegraded = (): void => {
          const entries: unknown[] = [];
          appendLivePartial(entries);
          sendJson(req, res, 200, JSON.stringify({ entries, todos: [] }), { "cache-control": "no-cache" });
        };
        if (!sessionInbox.has(sessionId)) {
          respondDegraded();
          return;
        }
        const frame: ControlRequestFrame = {
          version: 1,
          kind: "control",
          id: randomUUID(),
          command: "read-thread",
          ...(sinceParam !== undefined ? { since: sinceParam } : {})
        };
        void sessionInbox.dispatch(sessionId, frame, 20_000).then(
          (response) => {
            if (res.writableEnded || res.destroyed) return;
            const thread = response.thread;
            const entries: unknown[] = thread && Array.isArray(thread.entries) ? [...thread.entries] : [];
            const todos = thread && Array.isArray(thread.todos) ? thread.todos : [];
            const thinkingLevel = thread && typeof thread.thinkingLevel === "string" ? thread.thinkingLevel : undefined;
            appendLivePartial(entries);
            sendJson(
              req,
              res,
              200,
              JSON.stringify({ entries, todos, ...(thinkingLevel ? { thinkingLevel } : {}) }),
              { "cache-control": "no-cache" }
            );
          },
          () => {
            if (res.writableEnded || res.destroyed) return;
            respondDegraded();
          }
        );
        return;
      }
      // Pi no escribe el .jsonl hasta el primer mensaje: una sesión viva o
      // gestionada sin transcript todavía es un hilo vacío, nunca un 404.
      const isKnownLive =
        registry.has(sessionId) ||
        Boolean(options.sessionManager?.list().some((session) => session.sessionId === sessionId));
      const readEntries = readThreadEntries(sessionsDir, sessionId, sinceParam);
      if (!readEntries && !isKnownLive) {
        res.writeHead(404).end("Not Found");
        return;
      }
      const entries = readEntries ?? [];
      const partial = registry.getLivePartial?.(sessionId);
      if (partial && partial.text) {
        const session = registry.aggregate().sessions.find((s) => s.sessionId === sessionId);
        const isExplicitlyIdle = session && (session.activity === "idle" || session.activity === "error");
        const allEntries = readThreadEntries(sessionsDir, sessionId);
        const lastEntry = allEntries && allEntries.length > 0 ? allEntries[allEntries.length - 1] : null;
        const alreadyCommitted = lastEntry && lastEntry.role === "assistant" && lastEntry.text === partial.text;
        const hasLaterComplete = (allEntries ?? []).some((entry) => {
          const entryTime = Date.parse(entry.timestamp);
          return Number.isFinite(entryTime) && entryTime >= partial.updatedAtMs;
        });
        if (!isExplicitlyIdle && !alreadyCommitted && !hasLaterComplete) {
          entries.push({
            id: `live-${sessionId}`,
            role: "assistant",
            text: partial.text,
            partial: true
          } as unknown as (typeof entries)[number]);
        }
      }
      const todos = readTodoState(sessionsDir, sessionId);
      const thinkingLevel = readLatestThinkingLevel(sessionsDir, sessionId);
      sendJson(
        req,
        res,
        200,
        JSON.stringify({ entries, todos, ...(thinkingLevel ? { thinkingLevel } : {}) }),
        { "cache-control": "no-cache" }
      );
      return;
    }

    if (path === "/retire") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (!isRecord(value) || typeof value.sessionId !== "string") {
            res.writeHead(400).end("Bad Request");
            return;
          }
          registry.retire(value.sessionId);
          notifier?.onRetire(value.sessionId);
          quotaTracker?.observeSessions(registry.aggregate().sessions);
          scheduleBroadcast();
          res.writeHead(204).end();
        },
        () => {
          res.writeHead(400).end("Bad Request");
        }
      );
      return;
    }

    const respondControlError = (error: unknown): void => {
      if (error instanceof InboxDispatchError) {
        const status =
          error.code === "timeout" ? 504
          : error.code === "not_connected" ? 503
          : 502;
        const code = error.code === "not_connected" ? "session_offline" : error.code;
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: code }));
        return;
      }
      const code = error instanceof ControlError ? error.code : "io_error";
      const status =
        code === "timeout" ? 504
        : code === "no_socket" ? 503
        : 502;
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: code }));
    };

    const dispatchControl = async (
      targetId: string,
      command: ControlCommand,
      extras: {
        model?: { provider: string; id: string };
        image?: { mediaType: string; data: string; text?: string };
        text?: string;
        sender?: InboxSender;
        thinkingLevel?: string;
      } = {}
    ): Promise<{ id: string }> => {
      const remote = isRemoteSession(targetId);
      const endpoint = registry.controlEndpoint(targetId);
      if (sessionInbox.has(targetId) && (remote || !endpoint)) {
        const frame: ControlRequestFrame = {
          version: 1,
          kind: "control",
          id: randomUUID(),
          command,
          ...(extras.model ? { model: extras.model } : {}),
          ...(extras.thinkingLevel ? { thinkingLevel: extras.thinkingLevel } : {}),
          ...(extras.image ? { image: extras.image } : {}),
          ...(extras.text !== undefined ? { text: extras.text } : {}),
          ...(extras.sender ? { sender: extras.sender } : {})
        };
        await sessionInbox.dispatch(targetId, frame);
        return { id: frame.id };
      }
      if (remote) {
        throw new InboxDispatchError("not_connected", "session_offline");
      }
      if (!endpoint) {
        throw new ControlError("no_socket", "no-control-channel");
      }
      const result = await forwardControl(endpoint, command, extras);
      return { id: result.id };
    };

    const scheduleAutoAnswers = (payload: SessionPublish): void => {
      if (!autoAnswerReversible) return;
      const sessionId = payload.sessionId;
      for (const approval of payload.approvals) {
        const text = synthesizeAutoAnswer(approval);
        if (text === null) continue;
        const dedupeKey = `${sessionId}\u0000${approval.id}\u0000${text}`;
        if (handledAutoAnswers.has(dedupeKey)) continue;
        // Only auto-answer over a channel that can actually deliver; an
        // unavailable channel leaves the approval pending for a human.
        if (!registry.has(sessionId)) continue;
        if (!isRemoteSession(sessionId) && !registry.controlEndpoint(sessionId) && !sessionInbox.has(sessionId)) continue;
        handledAutoAnswers.add(dedupeKey);
        if (handledAutoAnswers.size > 500) {
          const first = handledAutoAnswers.values().next().value;
          if (typeof first === "string") handledAutoAnswers.delete(first);
        }
        void dispatchControl(sessionId, "answer", { text }).then(
          () => {
            recordAutoAnswer({
              sessionId,
              approvalId: approval.id,
              summary: approval.summary,
              chosenText: text,
              at: Date.now()
            });
          },
          () => {
            // Delivery failed: release the dedupe key so a later publish can retry.
            handledAutoAnswers.delete(dedupeKey);
          }
        );
      }
    };

    if (path === "/publish") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const payload = parsePublish(value);
          if (!payload) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          registry.publish(payload);
          notifier?.onPublish(payload);
          quotaTracker?.observeSessions(registry.aggregate().sessions);
          scheduleBroadcast();
          if (autoAnswerReversible) {
            scheduleAutoAnswers(payload);
          }
          if (pendingMessages && pendingMessages.count(payload.sessionId) > 0) {
            setImmediate(() => {
              void drainPendingMessages(payload.sessionId);
            });
          }
          res.writeHead(204).end();
        },
        () => {
          res.writeHead(400).end("Bad Request");
        }
      );
      return;
    }

    if (path === "/autoanswers") {
      if (req.method !== "GET") {
        res.writeHead(405).end("Method Not Allowed");
        return;
      }
      const newestFirst = [...autoAnswerAudit].reverse();
      sendJson(req, res, 200, JSON.stringify(newestFirst), { "cache-control": "no-cache" });
      return;
    }

    if (path === "/send") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (!isRecord(value) || typeof value.sessionId !== "string" || typeof value.message !== "string") {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const target = value.sessionId;
          const message = value.message;
          const queueIfOffline = value.queueIfOffline === true;
          if (queueIfOffline) {
            if (!SESSION_ID_PATTERN.test(target)) {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_session_id" }));
              return;
            }
            if (message.trim().length === 0) {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "empty" }));
              return;
            }
          }
          const sender: InboxSender | undefined =
            typeof value.senderSessionId === "string" && value.senderSessionId.trim().length > 0
              ? {
                  sessionId: value.senderSessionId.trim(),
                  ...(typeof value.senderName === "string" && value.senderName.trim().length > 0
                    ? { name: value.senderName.trim() }
                    : {}),
                  ...(typeof value.senderHost === "string" && value.senderHost.trim().length > 0
                    ? { host: value.senderHost.trim() }
                    : {})
                }
              : undefined;

          const tryQueueOffline = (): boolean => {
            if (!queueIfOffline || !pendingMessages) return false;
            const record = pendingMessages.enqueue({
              sessionId: target,
              message,
              ...(sender ? { sender } : {})
            });
            res.writeHead(202, { "content-type": "application/json" }).end(
              JSON.stringify({ id: record.id, queued: true, sessionId: target })
            );
            return true;
          };

          if (isRemoteSession(target)) {
            if (message.trim().length === 0) {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "empty" }));
              return;
            }
            dispatchControl(target, "send", { text: message, ...(sender ? { sender } : {}) }).then(
              (result) => {
                res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: result.id }));
              },
              (error: unknown) => {
                if (error instanceof InboxDispatchError && error.code === "not_connected" && tryQueueOffline()) {
                  return;
                }
                respondControlError(error);
              }
            );
            return;
          }

          forwardMessage({
            ...(effectivePresenceDir !== undefined ? { presenceDir: effectivePresenceDir } : {}),
            sessionId: target,
            message
          }).then(
            (result) => {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: result.id }));
            },
            (error: unknown) => {
              const code = error instanceof ForwardError ? error.code : "io_error";
              const endpoint = registry.controlEndpoint(target);
              // Only retry via control.endpoint/inbox for strictly pre-connect
              // failures (zero bytes sent to presence). Post-connect errors
              // (ack_timeout, invalid_ack, io_error) may already have delivered
              // the message and must not duplicate-send.
              const canFallbackToControl = code === "not_found" || code === "connect_timeout";
              if (canFallbackToControl && (endpoint || (registry.has(target) && sessionInbox.has(target)))) {
                dispatchControl(target, "send", { text: message, ...(sender ? { sender } : {}) }).then(
                  (result) => {
                    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: result.id }));
                  },
                  (dispatchErr: unknown) => {
                    const isOffline =
                      (dispatchErr instanceof InboxDispatchError && dispatchErr.code === "not_connected") ||
                      (dispatchErr instanceof ControlError && dispatchErr.code === "no_socket");
                    if (isOffline && tryQueueOffline()) return;
                    respondControlError(dispatchErr);
                  }
                );
                return;
              }
              if (code === "not_found" && tryQueueOffline()) {
                return;
              }
              const status =
                code === "not_found" ? 404
                : code === "empty" || code === "too_large" ? 400
                : code === "connect_timeout" || code === "ack_timeout" ? 504
                : 502;
              res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: code }));
            }
          );
          return;
        },
        () => {
          res.writeHead(400).end("Bad Request");
          return;
        }
      );
      return;
    }

    if (path === "/abort") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (!isRecord(value) || typeof value.sessionId !== "string") {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const wanted = value.sessionId;
          if (!registry.has(wanted)) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          if (!isRemoteSession(wanted) && !registry.controlEndpoint(wanted) && !sessionInbox.has(wanted)) {
            res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "no-control-channel" }));
            return;
          }
          dispatchControl(wanted, "abort").then(
            () => {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
            },
            respondControlError
          );
          return;
        },
        () => {
          res.writeHead(400).end("Bad Request");
          return;
        }
      );
      return;
    }

    if (path === "/compact" || path === "/reload") {
      const command = path === "/compact" ? "compact" : "reload";
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (!isRecord(value) || typeof value.sessionId !== "string") {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const wanted = value.sessionId;
          if (!registry.has(wanted)) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          if (!isRemoteSession(wanted) && !registry.controlEndpoint(wanted) && !sessionInbox.has(wanted)) {
            res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "no-control-channel" }));
            return;
          }
          dispatchControl(wanted, command).then(
            () => {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
            },
            respondControlError
          );
          return;
        },
        () => {
          res.writeHead(400).end("Bad Request");
          return;
        }
      );
      return;
    }

    if (path === "/answer") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (
            !isRecord(value) ||
            typeof value.sessionId !== "string" ||
            typeof value.text !== "string" ||
            value.text.trim().length === 0 ||
            value.text.length > 8192
          ) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const wanted = value.sessionId;
          const answerText = value.text;
          if (!registry.has(wanted)) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          if (!isRemoteSession(wanted) && !registry.controlEndpoint(wanted) && !sessionInbox.has(wanted)) {
            res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "no-control-channel" }));
            return;
          }
          dispatchControl(wanted, "answer", { text: answerText }).then(
            () => {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
            },
            respondControlError
          );
          return;
        },
        () => {
          res.writeHead(400).end("Bad Request");
          return;
        }
      );
      return;
    }

    if (path === "/image") {
      const IMAGE_MEDIA_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (
            !isRecord(value) ||
            typeof value.sessionId !== "string" ||
            typeof value.mediaType !== "string" ||
            !IMAGE_MEDIA_TYPES.has(value.mediaType) ||
            typeof value.data !== "string" ||
            value.data.length === 0 ||
            value.data.length > 900_000 ||
            (value.text !== undefined && (typeof value.text !== "string" || value.text.length > 8192))
          ) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const wanted = value.sessionId;
          const image = {
            mediaType: value.mediaType,
            data: value.data,
            ...(typeof value.text === "string" && value.text.length > 0 ? { text: value.text } : {})
          };
          if (!registry.has(wanted)) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          if (!isRemoteSession(wanted) && !registry.controlEndpoint(wanted) && !sessionInbox.has(wanted)) {
            res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "no-control-channel" }));
            return;
          }
          dispatchControl(wanted, "send-image", { image }).then(
            () => {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
            },
            respondControlError
          );
          return;
        },
        () => {
          res.writeHead(400).end("Bad Request");
          return;
        }
      );
      return;
    }

    if (path === "/model") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (
            !isRecord(value) ||
            typeof value.sessionId !== "string" ||
            typeof value.provider !== "string" || value.provider.length === 0 || value.provider.length > 256 ||
            typeof value.id !== "string" || value.id.length === 0 || value.id.length > 256
          ) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const wanted = value.sessionId;
          const model = { provider: value.provider, id: value.id };
          if (!registry.has(wanted)) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          if (!isRemoteSession(wanted) && !registry.controlEndpoint(wanted) && !sessionInbox.has(wanted)) {
            res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "no-control-channel" }));
            return;
          }
          dispatchControl(wanted, "set-model", { model }).then(
            () => {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
            },
            respondControlError
          );
          return;
        },
        () => {
          res.writeHead(400).end("Bad Request");
          return;
        }
      );
      return;
    }

    if (path === "/thinking") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (
            !isRecord(value) ||
            typeof value.sessionId !== "string" || value.sessionId.length === 0 || value.sessionId.length > 128 ||
            typeof value.level !== "string" ||
            !(THINKING_LEVELS as readonly string[]).includes(value.level)
          ) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const wanted = value.sessionId;
          const level = value.level;
          if (!registry.has(wanted)) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" }));
            return;
          }
          if (!isRemoteSession(wanted) && !registry.controlEndpoint(wanted) && !sessionInbox.has(wanted)) {
            res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "no-control-channel" }));
            return;
          }
          dispatchControl(wanted, "set-thinking-level", { thinkingLevel: level }).then(
            () => {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, level }));
            },
            respondControlError
          );
          return;
        },
        () => {
          res.writeHead(400).end("Bad Request");
          return;
        }
      );
      return;
    }

    res.writeHead(404).end("Not Found");
  };

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(204).end();
      return;
    }

    // Fixed API routes carry their own auth: they must demand auth even when
    // no shell is configured and even when the path matches no file. The shell
    // is the fallback for anything else, so an unknown path never leaks
    // whether it would need auth: without a shell it is a 404 either way.
    const path = (req.url ?? "/").split("?", 1)[0];
    const isExtensionRoute =
      (req.method === "POST" && (path === "/publish" || path === "/retire" || path === "/inbox/ack")) ||
      (req.method === "GET" && path === "/inbox");
    const isApiRoute =
      path === "/events" ||
      path === "/inbox" ||
      path === "/push/public-key" ||
      path === "/push/subscribe" ||
      path === "/push/unsubscribe" ||
      path === "/folders" ||
      path === "/workspaces" ||
      path.startsWith("/workspaces/") ||
      path.startsWith("/browser/") ||
      (req.method === "GET" && (path === "/sessions" || path === "/thread" || path === "/files" || path === "/subagents" || path === "/quota" || path === "/token-usage" || path === "/plugins/status" || path === "/autoanswers" || path === "/home-agent" || path === "/client-errors" || path.startsWith("/engram/"))) ||
      (req.method === "POST" && (path === "/publish" || path === "/retire" || path === "/inbox/ack" || path === "/send" || path === "/abort" || path === "/model" || path === "/thinking" || path === "/compact" || path === "/reload" || path === "/image" || path === "/answer" || path === "/sessions/start" || path === "/sessions/stop" || path === "/quota/refresh" || path === "/plugins/check" || path === "/plugins/update" || path === "/home-agent/start" || path === "/home-agent/mode" || path === "/client-errors"));

    if (isApiRoute) {
      const presented = req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.slice("Bearer ".length)
        : "";
      if (safeEqual(presented, token)) {
        handleAuthorizedRequest(req, res, path);
        return;
      }
      if (!isExtensionRoute && options.cloudflareAccess) {
        const assertion = req.headers["cf-access-jwt-assertion"];
        if (typeof assertion === "string" && assertion.length > 0) {
          void options.cloudflareAccess
            .verify(assertion)
            .then((ok) => {
              if (res.writableEnded) return;
              if (!ok) {
                res.writeHead(401).end("Unauthorized");
                return;
              }
              handleAuthorizedRequest(req, res, path);
            })
            .catch(() => {
              if (!res.writableEnded && !res.headersSent) {
                res.writeHead(401).end("Unauthorized");
              }
            });
          return;
        }
      }
      res.writeHead(401).end("Unauthorized");
      return;
    }

    if (req.method === "GET" && options.assetsDir) {
      const file = resolveAsset(options.assetsDir, req.url ?? "/");
      if (file !== null) {
        try {
          const data = readFileSync(file);
          const extension = file.split(".").pop() ?? "";
          const contentType = STATIC_CONTENT_TYPES[extension] ?? "application/octet-stream";
          const hashedAsset = /\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(file);
          sendBody(req, res, 200, contentType, data, {
            "cache-control": hashedAsset ? "public, max-age=31536000, immutable" : "no-cache"
          });
          return;
        } catch {
          // A missing file is a 404 below, not a 500: the shell is static.
        }
      }
      res.writeHead(404).end("Not Found");
      return;
    }

    res.writeHead(404).end("Not Found");
  });

  const openBrowserSockets = new Set<ServerWebSocket>();
  const pendingUpgradeSockets = new Set<{ destroy(): void }>();

  function parseBrowserInputPayload(payload: Record<string, unknown>): BrowserInputEvent | null {
    const kind = payload.kind;
    if (
      kind === "mouse" &&
      (payload.eventType === "mousePressed" ||
        payload.eventType === "mouseReleased" ||
        payload.eventType === "mouseMoved") &&
      typeof payload.x === "number" &&
      typeof payload.y === "number"
    ) {
      return {
        kind: "mouse",
        eventType: payload.eventType,
        x: payload.x,
        y: payload.y,
        ...(payload.button === "left" || payload.button === "middle" || payload.button === "right"
          ? { button: payload.button }
          : {}),
        ...(typeof payload.clickCount === "number" ? { clickCount: payload.clickCount } : {})
      };
    }
    if (
      kind === "wheel" &&
      typeof payload.x === "number" &&
      typeof payload.y === "number" &&
      typeof payload.deltaX === "number" &&
      typeof payload.deltaY === "number"
    ) {
      return {
        kind: "wheel",
        x: payload.x,
        y: payload.y,
        deltaX: payload.deltaX,
        deltaY: payload.deltaY
      };
    }
    if (
      kind === "key" &&
      (payload.eventType === "keyDown" || payload.eventType === "keyUp") &&
      typeof payload.key === "string"
    ) {
      return {
        kind: "key",
        eventType: payload.eventType,
        key: payload.key,
        ...(typeof payload.code === "string" ? { code: payload.code } : {}),
        ...(typeof payload.text === "string" ? { text: payload.text } : {}),
        ...(typeof payload.modifiers === "number" ? { modifiers: payload.modifiers } : {})
      };
    }
    if (kind === "text" && typeof payload.text === "string") {
      return { kind: "text", text: payload.text };
    }
    return null;
  }

  server.on("upgrade", (req, socket, head) => {
    const reject = (code: number, text: string) => {
      if (!socket.destroyed) {
        socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
      }
    };
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      reject(400, "Bad Request");
      return;
    }
    if (parsedUrl.pathname !== "/browser/ws") {
      socket.destroy();
      return;
    }
    const offeredProtocols = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const negotiatedProtocol = offeredProtocols.includes("pi-sync-v1") ? "pi-sync-v1" : undefined;
    const protocolTokenEntry = offeredProtocols.find((entry) => entry.startsWith("pi-sync-token."));
    let protocolToken = "";
    if (protocolTokenEntry) {
      try {
        protocolToken = Buffer.from(protocolTokenEntry.slice("pi-sync-token.".length), "base64url").toString("utf8");
      } catch {
        protocolToken = "";
      }
    }

    const attachBrowserSocket = () => {
      if (socket.destroyed) return;
      const bridge = options.browserBridge;
      if (!bridge || !bridge.enabled) {
        reject(503, "Service Unavailable");
        return;
      }
      const ws = acceptWebSocketUpgrade(req, socket, head, negotiatedProtocol);
      if (!ws) {
        reject(400, "Bad Request");
        return;
      }
      openBrowserSockets.add(ws);

      type WsWriteState =
        | { kind: "ready" }
        | { kind: "draining"; latestStatus: string | null; latestFrame: Buffer | null };
      let writeState: WsWriteState = { kind: "ready" };

      const flushNext = () => {
        if (ws.closed || writeState.kind !== "draining") return;
        const nextStatus = writeState.latestStatus;
        const nextFrame = writeState.latestFrame;
        writeState = { kind: "ready" };
        if (nextStatus && !ws.sendText(nextStatus)) {
          writeState = { kind: "draining", latestStatus: null, latestFrame: nextFrame };
          return;
        }
        if (nextFrame && !ws.sendBinary(nextFrame)) {
          writeState = { kind: "draining", latestStatus: null, latestFrame: null };
        }
      };

      ws.onDrain(flushNext);

      const enqueueStatus = (text: string) => {
        if (ws.closed) return;
        switch (writeState.kind) {
          case "draining":
            writeState.latestStatus = text;
            return;
          case "ready":
            if (!ws.sendText(text)) {
              writeState = { kind: "draining", latestStatus: null, latestFrame: null };
            }
            return;
        }
      };

      const enqueueFrame = (buf: Buffer) => {
        if (ws.closed) return;
        switch (writeState.kind) {
          case "draining":
            writeState.latestFrame = buf;
            return;
          case "ready":
            if (!ws.sendBinary(buf)) {
              writeState = { kind: "draining", latestStatus: null, latestFrame: null };
            }
            return;
        }
      };

      const unsubscribe = bridge.subscribe((event) => {
        if (event.type === "status") {
          enqueueStatus(JSON.stringify({ type: "status", status: event.status }));
        } else {
          enqueueFrame(Buffer.from(event.data, "base64"));
        }
      });

      ws.onText((raw) => {
        let msg: unknown;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (!isRecord(msg) || typeof msg.type !== "string") return;
        if (msg.type === "input" && isRecord(msg.input)) {
          const input = parseBrowserInputPayload(msg.input);
          if (input) void bridge.dispatchInput(input).catch(() => undefined);
          return;
        }
        if (msg.type === "viewport" && typeof msg.width === "number" && typeof msg.height === "number") {
          void bridge.setViewport({ width: msg.width, height: msg.height }).catch(() => undefined);
        }
      });

      ws.onClose(() => {
        openBrowserSockets.delete(ws);
        unsubscribe();
      });
    };

    const bearer = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice("Bearer ".length)
      : "";
    if (safeEqual(bearer, token) || safeEqual(protocolToken, token)) {
      attachBrowserSocket();
      return;
    }
    if (options.cloudflareAccess) {
      const assertion = req.headers["cf-access-jwt-assertion"];
      if (typeof assertion === "string" && assertion.length > 0) {
        const origin = req.headers.origin;
        const host = req.headers.host;
        let sameOrigin = false;
        if (typeof origin === "string" && typeof host === "string" && host.trim()) {
          try {
            const originUrl = new URL(origin);
            sameOrigin =
              (originUrl.protocol === "https:" || originUrl.protocol === "http:") &&
              originUrl.host.toLowerCase() === host.trim().toLowerCase();
          } catch {
            sameOrigin = false;
          }
        }
        if (!sameOrigin) {
          reject(403, "Forbidden");
          return;
        }
        pendingUpgradeSockets.add(socket);
        const onPendingError = () => {
          pendingUpgradeSockets.delete(socket);
          if (!socket.destroyed) socket.destroy();
        };
        const onPendingClose = () => {
          pendingUpgradeSockets.delete(socket);
        };
        socket.once("error", onPendingError);
        socket.once("close", onPendingClose);
        const releasePending = () => {
          pendingUpgradeSockets.delete(socket);
          socket.removeListener("error", onPendingError);
          socket.removeListener("close", onPendingClose);
        };
        void options.cloudflareAccess
          .verify(assertion)
          .then((ok) => {
            releasePending();
            if (socket.destroyed) return;
            if (!ok) {
              reject(401, "Unauthorized");
              return;
            }
            attachBrowserSocket();
          })
          .catch(() => {
            releasePending();
            reject(401, "Unauthorized");
          });
        return;
      }
    }
    reject(401, "Unauthorized");
  });

  const closeOpenBrowserSockets = () => {
    for (const sock of [...pendingUpgradeSockets]) sock.destroy();
    pendingUpgradeSockets.clear();
    for (const ws of [...openBrowserSockets]) ws.close(1001);
    openBrowserSockets.clear();
  };

  const originalClose = server.close.bind(server);
  server.close = ((callback?: (err?: Error) => void) => {
    closeOpenBrowserSockets();
    return originalClose(callback);
  }) as typeof server.close;

  server.once("close", () => {
    closeOpenBrowserSockets();
    sessionInbox.closeAll();
    unsubscribeQuota?.();
    unsubscribePlugins?.();
  });

  return server;
}
