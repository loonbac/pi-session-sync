import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import {
  diffSessionNotifications,
  resolveNotificationsState,
  urlBase64ToUint8Array,
  type NotifiableSession
} from "../client/src/lib/notifications.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function session(over: Partial<NotifiableSession> & { sessionId: string }): NotifiableSession {
  return {
    name: over.sessionId,
    activity: "idle",
    approvals: [],
    ...over
  };
}

test("first snapshot records baseline without emitting notifications", () => {
  const initial = [
    session({
      sessionId: "s1",
      activity: "idle",
      approvals: [{ id: "a1", summary: "Existing prompt" }]
    })
  ];
  const { events, nextSnapshot } = diffSessionNotifications(null, initial, {
    activeSessionId: null,
    docVisible: false
  });
  assert.equal(events.length, 0);
  assert.equal(nextSnapshot.get("s1")?.approvalIds.has("a1"), true);
});

test("new approval notifies once per approval id", () => {
  const { nextSnapshot: base } = diffSessionNotifications(null, [session({ sessionId: "s1" })], {
    activeSessionId: null,
    docVisible: true
  });

  const withApproval = [
    session({
      sessionId: "s1",
      name: "demo",
      approvals: [{ id: "q1", summary: "¿Confirmas?" }]
    })
  ];
  const first = diffSessionNotifications(base, withApproval, {
    activeSessionId: null,
    docVisible: true
  });
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].kind, "approval");
  assert.equal(first.events[0].tag, "pi-approval:s1:q1");
  assert.match(first.events[0].title, /demo/);
  assert.equal(first.events[0].body, "¿Confirmas?");

  const repeated = diffSessionNotifications(first.nextSnapshot, withApproval, {
    activeSessionId: null,
    docVisible: true
  });
  assert.equal(repeated.events.length, 0);
});

test("working -> idle emits done notification; idle/starting/unknown -> idle do not", () => {
  for (const activeState of ["thinking", "tooling", "editing"]) {
    const { nextSnapshot: base } = diffSessionNotifications(
      null,
      [session({ sessionId: "s1", name: "worker", activity: activeState })],
      { activeSessionId: null, docVisible: false }
    );
    const { events } = diffSessionNotifications(
      base,
      [session({ sessionId: "s1", name: "worker", activity: "idle" })],
      { activeSessionId: null, docVisible: false }
    );
    assert.equal(events.length, 1, `${activeState} -> idle must notify`);
    assert.equal(events[0].kind, "done");
    assert.equal(events[0].tag, "pi-done:s1");
  }

  for (const quietState of ["idle", "starting", "unknown"]) {
    const { nextSnapshot: base } = diffSessionNotifications(
      null,
      [session({ sessionId: "s1", activity: quietState })],
      { activeSessionId: null, docVisible: false }
    );
    const { events } = diffSessionNotifications(
      base,
      [session({ sessionId: "s1", activity: "idle" })],
      { activeSessionId: null, docVisible: false }
    );
    assert.equal(events.length, 0, `${quietState} -> idle must not notify`);
  }
});

test("transition into error notifies once until leaving error", () => {
  const { nextSnapshot: base } = diffSessionNotifications(
    null,
    [session({ sessionId: "s1", name: "api", activity: "thinking" })],
    { activeSessionId: null, docVisible: false }
  );
  const entered = diffSessionNotifications(
    base,
    [session({ sessionId: "s1", name: "api", activity: "error" })],
    { activeSessionId: null, docVisible: false }
  );
  assert.equal(entered.events.length, 1);
  assert.equal(entered.events[0].kind, "error");
  assert.equal(entered.events[0].tag, "pi-error:s1");

  const stayed = diffSessionNotifications(
    entered.nextSnapshot,
    [session({ sessionId: "s1", name: "api", activity: "error" })],
    { activeSessionId: null, docVisible: false }
  );
  assert.equal(stayed.events.length, 0);
});

test("suppresses notifications only for the visible active session", () => {
  const { nextSnapshot: base } = diffSessionNotifications(
    null,
    [
      session({ sessionId: "s1", activity: "thinking" }),
      session({ sessionId: "s2", activity: "thinking" })
    ],
    { activeSessionId: "s1", docVisible: true }
  );

  const visibleActive = diffSessionNotifications(
    base,
    [
      session({ sessionId: "s1", activity: "idle" }),
      session({ sessionId: "s2", activity: "idle" })
    ],
    { activeSessionId: "s1", docVisible: true }
  );
  assert.deepEqual(visibleActive.events.map((e) => e.sessionId), ["s2"]);

  const hiddenActive = diffSessionNotifications(
    base,
    [
      session({ sessionId: "s1", activity: "idle" }),
      session({ sessionId: "s2", activity: "thinking" })
    ],
    { activeSessionId: "s1", docVisible: false }
  );
  assert.deepEqual(hiddenActive.events.map((e) => e.sessionId), ["s1"]);
});

test("resolveNotificationsState maps permission and stored preference exhaustively", () => {
  assert.equal(resolveNotificationsState("unsupported", null), "unsupported");
  assert.equal(resolveNotificationsState("denied", "on"), "denied");
  assert.equal(resolveNotificationsState("default", "on"), "default");
  assert.equal(resolveNotificationsState("granted", "off"), "disabled");
  assert.equal(resolveNotificationsState("granted", "on"), "enabled");
  assert.equal(resolveNotificationsState("granted", null), "enabled");
});

test("urlBase64ToUint8Array decodes unpadded base64url VAPID public keys", () => {
  const bytes = urlBase64ToUint8Array("AQID_v8");
  assert.deepEqual(Array.from(bytes), [1, 2, 3, 254, 255]);
});

test("main.tsx and deploy.mjs wire notifications and Web Push without disturbing footer invariant", () => {
  const main = readFileSync(join(repoRoot, "client", "src", "main.tsx"), "utf8");
  assert.match(main, /NotificationToggle token=\{token\}/, "el rail renderiza el control de notificaciones con token");
  assert.match(main, /diffSessionNotifications/, "evalúa transiciones de sesión al recibir el agregado");
  assert.match(main, /isPushSubscriptionActive/, "evita duplicados locales cuando Web Push está activo");
  assert.match(main, /syncPushSubscription\(token\)/, "actualiza suscripción Web Push automáticamente");
  assert.match(main, /pi-sync-open-session/, "escucha clics en notificación enviados por el SW");
  assert.match(main, /get\("session"\)/, "abre la sesión al iniciar desde ?session=");

  const deploy = readFileSync(join(repoRoot, "client", "scripts", "deploy.mjs"), "utf8");
  assert.match(deploy, /addEventListener\("push"/, "el SW maneja eventos Web Push");
  assert.match(deploy, /addEventListener\("notificationclick"/, "el SW maneja notificationclick");
});
