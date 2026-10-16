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

  function prune(): void {
    if (sessionTtlMs <= 0) return;
    const cutoff = now() - sessionTtlMs;
    for (const [key, session] of live) {
      if (session.lastSeen <= cutoff) {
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
      }
      prune();
    },
    retire(sessionId: string): void {
      live.delete(sessionId);
      livePartials.delete(sessionId);
      prune();
    },
    aggregate(): SessionAggregate {
      prune();
      return { sessions: [...live.values()], subagents: subagentCount() };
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
