/**
 * Local (browser + Service Worker) notification logic for live Pi sessions.
 *
 * Phase 1 of notifications: alerts while the PWA is open or in the background,
 * with zero backend dependencies or VAPID keys. Real Web Push (closed app /
 * locked screen on iOS 16.4+) is planned as Phase 2.
 */

export type NotificationKind = "approval" | "done" | "error";

export type NotificationsState = "unsupported" | "denied" | "default" | "enabled" | "disabled";

export interface NotifiableApproval {
  id: string;
  summary: string;
  message?: string;
}

export interface NotifiableSession {
  sessionId: string;
  name: string;
  activity: string;
  approvals: NotifiableApproval[];
}

export interface SessionNotificationMemory {
  activity: string;
  approvalIds: Set<string>;
}

export interface SessionNotificationEvent {
  kind: NotificationKind;
  tag: string;
  title: string;
  body: string;
  sessionId: string;
}

const STORAGE_KEY = "pi-sync-notifications";

export function isWorkingActivity(activity: string): boolean {
  return activity === "thinking" || activity === "tooling" || activity === "editing";
}

export function snapshotSessions(sessions: NotifiableSession[]): Map<string, SessionNotificationMemory> {
  const snapshot = new Map<string, SessionNotificationMemory>();
  for (const session of sessions) {
    snapshot.set(session.sessionId, {
      activity: session.activity,
      approvalIds: new Set(session.approvals.map((approval) => approval.id))
    });
  }
  return snapshot;
}

export function diffSessionNotifications(
  prev: Map<string, SessionNotificationMemory> | null,
  next: NotifiableSession[],
  options: { activeSessionId: string | null; docVisible: boolean }
): { events: SessionNotificationEvent[]; nextSnapshot: Map<string, SessionNotificationMemory> } {
  const nextSnapshot = snapshotSessions(next);
  // First snapshot establishes baseline without spamming existing sessions.
  if (prev === null) {
    return { events: [], nextSnapshot };
  }

  const events: SessionNotificationEvent[] = [];
  for (const session of next) {
    if (options.docVisible && options.activeSessionId === session.sessionId) {
      continue;
    }
    const prevEntry = prev.get(session.sessionId);

    for (const approval of session.approvals) {
      if (prevEntry?.approvalIds.has(approval.id)) continue;
      events.push({
        kind: "approval",
        tag: `pi-approval:${session.sessionId}:${approval.id}`,
        title: `${session.name} necesita tu respuesta`,
        body: approval.summary || approval.message || "Solicitud pendiente",
        sessionId: session.sessionId
      });
    }

    if (prevEntry && isWorkingActivity(prevEntry.activity) && session.activity === "idle") {
      events.push({
        kind: "done",
        tag: `pi-done:${session.sessionId}`,
        title: `${session.name} terminó`,
        body: "La sesión está lista para tu siguiente mensaje.",
        sessionId: session.sessionId
      });
    }

    if (prevEntry && prevEntry.activity !== "error" && session.activity === "error") {
      events.push({
        kind: "error",
        tag: `pi-error:${session.sessionId}`,
        title: `Error en ${session.name}`,
        body: "La sesión entró en estado de error.",
        sessionId: session.sessionId
      });
    }
  }

  return { events, nextSnapshot };
}

export function resolveNotificationsState(
  permission: NotificationPermission | "unsupported",
  storedPref: string | null
): NotificationsState {
  switch (permission) {
    case "unsupported":
      return "unsupported";
    case "denied":
      return "denied";
    case "default":
      return "default";
    case "granted":
      return storedPref === "off" ? "disabled" : "enabled";
  }
}

function readStoredPref(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveNotificationsPref(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? "on" : "off");
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function readNotificationsState(): NotificationsState {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  return resolveNotificationsState(Notification.permission, readStoredPref());
}

export async function requestNotificationsPermission(): Promise<NotificationsState> {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  try {
    const permission = await Notification.requestPermission();
    const next = resolveNotificationsState(permission, "on");
    if (next === "enabled") saveNotificationsPref(true);
    return next;
  } catch {
    return readNotificationsState();
  }
}

export async function showSessionNotification(event: SessionNotificationEvent): Promise<void> {
  if (readNotificationsState() !== "enabled") return;
  const options: NotificationOptions = {
    body: event.body,
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    tag: event.tag,
    data: { sessionId: event.sessionId }
  };

  try {
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration?.active) {
        await registration.showNotification(event.title, options);
        return;
      }
    }
    new Notification(event.title, options);
  } catch {
    // Ignore platform/permission errors during background dispatch.
  }
}
