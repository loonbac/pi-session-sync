import { resolveSyncConfig } from "../shared/config.js";
import type { LivePartial, SessionActivity, SessionApproval, SessionPublish } from "../shared/types.js";

/**
 * What this session looks like to the PWA.
 *
 * Keeps the latest normalized snapshot: identity once, activity as it changes.
 * Approvals are the session's own pending questions — the only ones it can see,
 * because pending consents live in this process's memory and no other session's
 * extension can read them.
 */
export class SessionState {
  private snapshot: SessionPublish = {
    app: "pi-session-sync",
    sessionId: "",
    name: "unnamed",
    cwd: "",
    provider: "unknown",
    model: "unknown",
    activity: "starting",
    startedAt: Math.floor(Date.now() / 1000),
    approvals: []
  };

  startSession(partial: Partial<SessionPublish> = {}): SessionPublish {
    this.snapshot = {
      ...this.snapshot,
      ...partial,
      app: "pi-session-sync",
      activity: partial.activity ?? "starting",
      startedAt: partial.startedAt ?? Math.floor(Date.now() / 1000),
      approvals: partial.approvals ?? []
    };
    delete this.snapshot.livePartial;
    return this.view();
  }

  update(partial: Partial<SessionPublish>): SessionPublish {
    this.snapshot = { ...this.snapshot, ...partial, app: "pi-session-sync" };
    return this.view();
  }

  setActivity(activity: SessionActivity): SessionPublish {
    return this.update({ activity });
  }

  setApprovals(approvals: SessionApproval[]): SessionPublish {
    return this.update({ approvals });
  }

  setLivePartial(livePartial?: LivePartial): SessionPublish {
    if (livePartial) {
      this.snapshot = { ...this.snapshot, livePartial };
    } else {
      const next = { ...this.snapshot };
      delete next.livePartial;
      this.snapshot = next;
    }
    return this.view();
  }

  view(): SessionPublish {
    const copy: SessionPublish = {
      ...this.snapshot,
      approvals: [...this.snapshot.approvals]
    };
    if (this.snapshot.livePartial) {
      copy.livePartial = { ...this.snapshot.livePartial };
    }
    return copy;
  }
}

/** How long an open session waits between reports, in milliseconds. */
export function heartbeatMs(): number {
  return resolveSyncConfig().heartbeatMs;
}
