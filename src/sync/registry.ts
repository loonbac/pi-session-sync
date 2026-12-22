import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { findLivePresenceRecord, listLivePresenceRecords } from "./forward.js";
import { findTranscript } from "./thread.js";
import type { LivePartial, SessionAggregate, SessionPublish, SessionSnapshot } from "../shared/types.js";

export interface SessionRegistryOptions {
  now?: () => number;
  /** How long a session stays live without reporting, in milliseconds. */
  sessionTtlMs?: number;
  /** Live subagents behind the aggregate; 0 when there is no evidence of any. */
  subagentCount?: () => number;
}

export interface SessionRegistry {
  publish(payload: SessionPublish): void;
  /** True while this session is live, needed to tell 404 from "no channel yet". */
  has(sessionId: string): boolean;
  /** The session's own control socket, or null when it never published one. */
  controlEndpoint(sessionId: string): string | null;
  /** The session's working directory while live, or null when unknown. */
  cwdOf(sessionId: string): string | null;
  /** Drop expired sessions and their live partials. */
  prune(): void;
  retire(sessionId: string): void;
  aggregate(): SessionAggregate;
  getLivePartial(sessionId: string): LivePartial | undefined;
  setLivePartial(sessionId: string, partial: LivePartial | undefined): void;
}

const DEFAULT_SESSION_TTL_MS = 300_000;

/**
 * Every live Pi session, keyed by session id.
 *
 * Sessions report to one shared daemon, so the daemon is the only place that
 * can see all of them at once. A republish only refreshes: the same session
 * never appears twice, and a session that stops reporting drops out once its
 * TTL expires instead of haunting the list.
 */
export function createSessionRegistry(options: SessionRegistryOptions = {}): SessionRegistry {
  const now = options.now ?? Date.now;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const subagentCount = options.subagentCount ?? (() => 0);
  const live = new Map<string, SessionSnapshot>();
  const livePartials = new Map<string, LivePartial>();

  function isLive(session: SessionSnapshot, cutoff: number): boolean {
    return sessionTtlMs <= 0 || session.lastSeen > cutoff;
  }

  function getLiveSession(sessionId: string): SessionSnapshot | undefined {
    const session = live.get(sessionId);
    if (!session) return undefined;
    return isLive(session, now() - sessionTtlMs) ? session : undefined;
  }

  function prune(): void {
    if (sessionTtlMs <= 0) return;
    const cutoff = now() - sessionTtlMs;
    for (const [key, session] of live) {
      if (!isLive(session, cutoff)) {
        live.delete(key);
        livePartials.delete(key);
      }
    }
  }

  return {
    publish(payload: SessionPublish): void {
      const at = now();
      live.set(payload.sessionId, { ...payload, lastSeen: at });
      if (payload.livePartial) {
        livePartials.set(payload.sessionId, payload.livePartial);
      } else {
        livePartials.delete(payload.sessionId);
      }
      prune();
    },
    has(sessionId: string): boolean {
      return getLiveSession(sessionId) !== undefined;
    },
    controlEndpoint(sessionId: string): string | null {
      return getLiveSession(sessionId)?.control?.endpoint ?? null;
    },
    cwdOf(sessionId: string): string | null {
      return getLiveSession(sessionId)?.cwd ?? null;
    },
    prune,
    retire(sessionId: string): void {
      live.delete(sessionId);
      livePartials.delete(sessionId);
      prune();
    },
    aggregate(): SessionAggregate {
      const cutoff = now() - sessionTtlMs;
      const sessions = [...live.values()].filter((session) => isLive(session, cutoff));
      return { sessions, subagents: subagentCount() };
    },
    getLivePartial(sessionId: string): LivePartial | undefined {
      return livePartials.get(sessionId);
    },
    setLivePartial(sessionId: string, partial: LivePartial | undefined): void {
      if (partial) {
        livePartials.set(sessionId, partial);
      } else {
        livePartials.delete(sessionId);
      }
    }
  };
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DEFAULT_DISCOVERY_WINDOW_MS = 1_800_000; // 30 minutes

// Separate from pwa/group.js's projectNameOf (outside tsconfig rootDir "src";
// discovery returns "" for empty cwd instead of the UI label "sin proyecto").
function deriveDiscoveryProjectName(cwd: string): string {
  if (!cwd) return "";
  if (cwd === "/") return "/";
  const trimmed = cwd.endsWith("/") ? cwd.slice(0, -1) : cwd;
  const last = trimmed.split("/").pop();
  return last || "";
}

interface TranscriptMetadata {
  sessionId: string;
  cwd: string;
  name: string;
  provider: string;
  model: string;
  startedAt: number;
}

interface MetadataCacheEntry {
  mtimeMs: number;
  size: number;
  metadata: TranscriptMetadata;
}

// Discovery walks recent transcripts every refresh; the first lines of a file
// only change when the file does, so cache them by mtime + size.
const metadataCache = new Map<string, MetadataCacheEntry>();

function readTranscriptMetadata(filePath: string, fallbackSessionId: string, fallbackTimeMs: number): TranscriptMetadata | null {
  try {
    const stat = statSync(filePath);
    const cached = metadataCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.metadata;
    }
  } catch {
    return null;
  }
  let cwd = "";
  let provider = "";
  let model = "";
  let startedAt = Math.floor(fallbackTimeMs / 1000);
  let hasValidRecord = false;

  try {
    const content = readFileSync(filePath, "utf8");
    const lines = content.split("\n", 20);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;
      hasValidRecord = true;
      if (parsed.type === "session") {
        if (typeof parsed.cwd === "string") cwd = parsed.cwd;
        if (typeof parsed.timestamp === "string") {
          const parsedTime = Date.parse(parsed.timestamp);
          if (Number.isFinite(parsedTime)) {
            startedAt = Math.floor(parsedTime / 1000);
          }
        }
      } else if (parsed.type === "model_change") {
        if (typeof parsed.provider === "string") provider = parsed.provider;
        if (typeof parsed.modelId === "string") model = parsed.modelId;
        else if (typeof parsed.model === "string") model = parsed.model;
      }
      if (cwd && model) break;
    }
  } catch {
    return null;
  }

  if (!hasValidRecord) return null;
  const name = cwd ? deriveDiscoveryProjectName(cwd) : fallbackSessionId;
  const metadata = { sessionId: fallbackSessionId, cwd, name, provider, model, startedAt };
  try {
    const stat = statSync(filePath);
    metadataCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, metadata });
    if (metadataCache.size > 128) {
      const oldest = metadataCache.keys().next().value;
      if (oldest !== undefined) metadataCache.delete(oldest);
    }
  } catch {
    // Sin stat no se cachea; la próxima llamada lo reintenta.
  }
  return metadata;
}

export interface DiscoveryOptions {
  presenceDir?: string;
  sessionsDir?: string;
  discoveryWindowMs?: number;
  now?: () => number;
}

/**
 * Discover all open and recent Pi conversations without mutating the registry's
 * published state.
 *
 * Deduplicates by sessionId: published > attached > transcript.
 * - published: was POSTed to /publish. reachable only if a live presence socket exists.
 * - attached: has a live presence socket. reachable: true, activity: "unknown".
 * - transcript: recent transcript within discoveryWindowMs. reachable: false, activity: "unknown".
 */
export function discoverSessions(
  publishedSessions: SessionSnapshot[],
  options: DiscoveryOptions = {}
): SessionSnapshot[] {
  const now = options.now ?? Date.now;
  const currentTime = now();
  const windowMs = options.discoveryWindowMs ?? DEFAULT_DISCOVERY_WINDOW_MS;
  const cutoff = currentTime - windowMs;

  const result = new Map<string, SessionSnapshot>();

  // 1. Published sessions always win.
  for (const session of publishedSessions) {
    const isReachable = options.presenceDir
      ? Boolean(findLivePresenceRecord(options.presenceDir, session.sessionId))
      : false;
    result.set(session.sessionId, {
      ...session,
      source: "published",
      reachable: isReachable
    });
  }

  // 2. Attached sessions from presenceDir (usable presence socket exists).
  if (options.presenceDir) {
    const livePresence = listLivePresenceRecords(options.presenceDir);
    for (const [sessionId, record] of livePresence) {
      if (result.has(sessionId)) continue;

      let meta: TranscriptMetadata = {
        sessionId,
        cwd: "",
        name: sessionId,
        provider: "",
        model: "",
        startedAt: Math.floor(record.createdAt / 1000)
      };

      if (options.sessionsDir) {
        try {
          const transcriptPath = findTranscript(options.sessionsDir, sessionId);
          if (transcriptPath) {
            const transcriptMeta = readTranscriptMetadata(transcriptPath, sessionId, record.createdAt);
            if (transcriptMeta) meta = transcriptMeta;
          }
        } catch {
          // ignore error
        }
      }

      result.set(sessionId, {
        app: "pi-session-sync",
        sessionId,
        name: meta.name,
        cwd: meta.cwd,
        provider: meta.provider,
        model: meta.model,
        activity: "unknown",
        startedAt: meta.startedAt,
        approvals: [],
        lastSeen: record.createdAt,
        source: "attached",
        reachable: true
      });
    }
  }

  // 3. Recent transcripts from sessionsDir (bounded by recency window).
  if (options.sessionsDir) {
    try {
      const projects = readdirSync(options.sessionsDir);
      const recentTranscripts = new Map<string, { path: string; mtimeMs: number }>();

      for (const project of projects) {
        const dir = join(options.sessionsDir, project);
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
          if (result.has(sessionId)) continue;

          const filePath = join(dir, file);
          try {
            const stat = statSync(filePath);
            if (stat.mtimeMs < cutoff) continue;
            const existing = recentTranscripts.get(sessionId);
            if (!existing || stat.mtimeMs > existing.mtimeMs) {
              recentTranscripts.set(sessionId, { path: filePath, mtimeMs: stat.mtimeMs });
            }
          } catch {
            continue;
          }
        }
      }

      for (const [sessionId, transcript] of recentTranscripts) {
        if (result.has(sessionId)) continue;

        const meta = readTranscriptMetadata(transcript.path, sessionId, transcript.mtimeMs);
        if (!meta) continue;
        result.set(sessionId, {
          app: "pi-session-sync",
          sessionId,
          name: meta.name,
          cwd: meta.cwd,
          provider: meta.provider,
          model: meta.model,
          activity: "unknown",
          startedAt: meta.startedAt,
          approvals: [],
          lastSeen: transcript.mtimeMs,
          source: "transcript",
          reachable: false
        });
      }
    } catch {
      // Missing or unreadable sessions directory skipped silently.
    }
  }

  return [...result.values()];
}
