/**
 * Browser + Service Worker + Web Push (VAPID) notification logic for Pi sessions.
 *
 * Phase 1 uses local `showNotification` while the PWA is open or in background.
 * Phase 2 upgrades granted clients to real Web Push (`PushManager`) so alerts
 * arrive even when the PWA is closed or the screen is locked (iOS 16.4+).
 * When a PushManager subscription is active, local dispatch is skipped to
 * prevent duplicate alerts (iOS requires every push event to call showNotification).
 */

import { authHeaders } from "./auth-headers";
import { playNotificationSound } from "./notification-sound";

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
const PUSH_ACTIVE_KEY = "pi-sync-push-active";
let pushSyncSeq = 0;
let inFlightSubscribe: { promise: Promise<Response>; endpoint: string } | null = null;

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

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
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

function setPushActiveFlag(active: boolean): void {
  try {
    localStorage.setItem(PUSH_ACTIVE_KEY, active ? "1" : "0");
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function isPushSubscriptionActive(): boolean {
  try {
    return localStorage.getItem(PUSH_ACTIVE_KEY) === "1";
  } catch {
    return false;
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

export async function syncPushSubscription(token: string): Promise<boolean> {
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    setPushActiveFlag(false);
    return false;
  }

  const seq = ++pushSyncSeq;
  const isStale = () => seq !== pushSyncSeq || readNotificationsState() !== "enabled";

  try {
    const keyRes = await fetch("./push/public-key", {
      headers: authHeaders(token)
    });
    if (isStale()) return false;
    if (!keyRes.ok) {
      setPushActiveFlag(false);
      return false;
    }
    const keyPayload = (await keyRes.json()) as { publicKey?: string };
    if (isStale()) return false;
    if (!keyPayload.publicKey || typeof keyPayload.publicKey !== "string") {
      setPushActiveFlag(false);
      return false;
    }

    const registration = await navigator.serviceWorker.ready;
    if (isStale()) return false;
    if (!registration.pushManager) {
      setPushActiveFlag(false);
      return false;
    }

    let subscription = await registration.pushManager.getSubscription();
    if (isStale()) return false;
    let created = false;
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyPayload.publicKey)
      });
      created = true;
    }
    if (isStale()) {
      if (created) void subscription.unsubscribe().catch(() => {});
      return false;
    }

    const subJson = subscription.toJSON();
    if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) {
      setPushActiveFlag(false);
      return false;
    }

    const subscribePromise = fetch("./push/subscribe", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeaders(token)
      },
      body: JSON.stringify({
        endpoint: subJson.endpoint,
        keys: { p256dh: subJson.keys.p256dh, auth: subJson.keys.auth }
      })
    });
    const tracked = { promise: subscribePromise, endpoint: subJson.endpoint };
    inFlightSubscribe = tracked;
    let saveRes: Response;
    try {
      saveRes = await subscribePromise;
    } finally {
      if (inFlightSubscribe === tracked) inFlightSubscribe = null;
    }
    if (isStale()) return false;
    const ok = saveRes.ok;
    setPushActiveFlag(ok);
    return ok;
  } catch {
    if (!isStale()) setPushActiveFlag(false);
    return false;
  }
}

export async function unsubscribePush(token: string): Promise<void> {
  const seq = ++pushSyncSeq;
  setPushActiveFlag(false);
  const pendingSubscribe = inFlightSubscribe;
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    const endpoints = new Set<string>();
    if (subscription?.endpoint) {
      endpoints.add(subscription.endpoint);
      await subscription.unsubscribe().catch(() => {});
    }
    if (pendingSubscribe) {
      endpoints.add(pendingSubscribe.endpoint);
      await pendingSubscribe.promise.catch(() => {});
    }
    if (seq !== pushSyncSeq || endpoints.size === 0) return;
    for (const endpoint of endpoints) {
      await fetch("./push/unsubscribe", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders(token)
        },
        body: JSON.stringify({ endpoint })
      }).catch(() => {});
    }
  } catch {
    // Ignore errors while tearing down subscription.
  }
}

export async function showSessionNotification(event: SessionNotificationEvent): Promise<void> {
  if (readNotificationsState() !== "enabled") return;
  playNotificationSound(event.kind);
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
