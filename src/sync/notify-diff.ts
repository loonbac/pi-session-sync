import type { PushPayload, SessionPublish } from "../shared/types.js";

interface SessionNotificationMemory {
  activity: string;
  approvalIds: Set<string>;
}

export interface SessionNotifier {
  onPublish(snapshot: SessionPublish): PushPayload[];
  onRetire(sessionId: string): void;
}

function isWorkingActivity(activity: string): boolean {
  return activity === "thinking" || activity === "tooling" || activity === "editing";
}

function sessionDisplayName(snapshot: SessionPublish): string {
  const name = (snapshot.name || "").trim();
  if (name && name.toLowerCase() !== "unnamed") return name;
  const cwd = (snapshot.cwd || "").replace(/\/+$/, "");
  const base = cwd ? cwd.split("/").pop() || "" : "";
  return base || snapshot.sessionId;
}

/**
 * Tracks per-session activity and approval ids on the daemon side and emits
 * push notification payloads for the exact three agreed events:
 * - new approval/question id
 * - working (`thinking|tooling|editing`) -> `idle`
 * - transition into `error`
 *
 * The first publish observed for a session establishes its baseline silently
 * so daemon restarts never spam already-pending approvals.
 */
export function createSessionNotifier(options: { send?: (payload: PushPayload) => void | Promise<void> } = {}): SessionNotifier {
  const seen = new Map<string, SessionNotificationMemory>();

  return {
    onPublish(snapshot) {
      const prev = seen.get(snapshot.sessionId);
      const nextApprovalIds = new Set(snapshot.approvals.map((approval) => approval.id));
      seen.set(snapshot.sessionId, {
        activity: snapshot.activity,
        approvalIds: nextApprovalIds
      });

      if (!prev) return [];

      const name = sessionDisplayName(snapshot);
      const events: PushPayload[] = [];

      for (const approval of snapshot.approvals) {
        if (prev.approvalIds.has(approval.id)) continue;
        events.push({
          kind: "approval",
          tag: `pi-approval:${snapshot.sessionId}:${approval.id}`,
          title: `${name} necesita tu respuesta`,
          body: approval.summary || approval.message || "Solicitud pendiente",
          sessionId: snapshot.sessionId
        });
      }

      if (isWorkingActivity(prev.activity) && snapshot.activity === "idle") {
        events.push({
          kind: "done",
          tag: `pi-done:${snapshot.sessionId}`,
          title: `${name} terminó`,
          body: "La sesión está lista para tu siguiente mensaje.",
          sessionId: snapshot.sessionId
        });
      }

      if (prev.activity !== "error" && snapshot.activity === "error") {
        events.push({
          kind: "error",
          tag: `pi-error:${snapshot.sessionId}`,
          title: `Error en ${name}`,
          body: "La sesión entró en estado de error.",
          sessionId: snapshot.sessionId
        });
      }

      if (options.send) {
        for (const event of events) {
          void Promise.resolve(options.send(event)).catch(() => {});
        }
      }
      return events;
    },
    onRetire(sessionId) {
      seen.delete(sessionId);
    }
  };
}
