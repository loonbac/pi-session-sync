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
  /** The host where this session is running while live, or null when unknown. */
  hostOf(sessionId: string): string | null;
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
      // Única fuente de la lista viva (S1): toda entrada del registro es una
      // sesión publicada por su extensión, y así queda etiquetada.
      live.set(payload.sessionId, { ...payload, lastSeen: at, source: "published" });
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
    hostOf(sessionId: string): string | null {
      return getLiveSession(sessionId)?.host ?? null;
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
