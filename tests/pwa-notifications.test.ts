import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import {
  diffSessionNotifications,
  isPushSubscriptionActive,
  resolveNotificationsState,
  syncPushSubscription,
  unsubscribePush,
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

test("unsubscribePush cancels an in-flight syncPushSubscription", async () => {
  const storage = new Map<string, string>();
  const fetched: string[] = [];
  let resolveKey!: (res: Response) => void;
  const origWindow = globalThis.window;
  const origNav = globalThis.navigator;
  const origStorage = globalThis.localStorage;
  const origNotif = globalThis.Notification;
  const origFetch = globalThis.fetch;

  Object.defineProperty(globalThis, "window", { value: { PushManager: class {} }, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => null } }), getRegistration: async () => undefined } }, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } }, configurable: true });
  Object.defineProperty(globalThis, "Notification", { value: { permission: "granted" }, configurable: true });
  Object.defineProperty(globalThis, "fetch", { value: (url: string) => { fetched.push(url); return new Promise<Response>((r) => { resolveKey = r; }); }, configurable: true });
  storage.set("pi-sync-notifications", "on");

  try {
    const syncPromise = syncPushSubscription("tok");
    await unsubscribePush("tok");
    resolveKey(new Response(JSON.stringify({ publicKey: "AQID" }), { status: 200 }));
    assert.equal(await syncPromise, false);
    assert.equal(isPushSubscriptionActive(), false);
    assert.deepEqual(fetched, ["./push/public-key"]);
  } finally {
    Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: origNav, configurable: true });
    Object.defineProperty(globalThis, "localStorage", { value: origStorage, configurable: true });
    Object.defineProperty(globalThis, "Notification", { value: origNotif, configurable: true });
    Object.defineProperty(globalThis, "fetch", { value: origFetch, configurable: true });
  }
});

test("unsubscribePush waits for an in-flight POST /push/subscribe before sending /push/unsubscribe", async () => {
  const storage = new Map<string, string>();
  const events: string[] = [];
  let resolveSubscribe!: (res: Response) => void;
  let unsubscribedLocal = false;
  const origWindow = globalThis.window;
  const origNav = globalThis.navigator;
  const origStorage = globalThis.localStorage;
  const origNotif = globalThis.Notification;
  const origFetch = globalThis.fetch;

  const sub = {
    endpoint: "https://push.example/sub/1",
    toJSON: () => ({
      endpoint: "https://push.example/sub/1",
      keys: { p256dh: "AAAA", auth: "BBBB" }
    }),
    unsubscribe: async () => {
      unsubscribedLocal = true;
      events.push("local-unsub");
      return true;
    }
  };
  const reg = { pushManager: { getSubscription: async () => sub } };

  Object.defineProperty(globalThis, "window", { value: { PushManager: class {} }, configurable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: {
      serviceWorker: {
        ready: Promise.resolve(reg),
        getRegistration: async () => reg
      }
    },
    configurable: true
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); }
    },
    configurable: true
  });
  Object.defineProperty(globalThis, "Notification", { value: { permission: "granted" }, configurable: true });
  Object.defineProperty(globalThis, "fetch", {
    value: (url: string) => {
      events.push(`fetch:${url}`);
      if (url === "./push/public-key") {
        return Promise.resolve(new Response(JSON.stringify({ publicKey: "AQID" }), { status: 200 }));
      }
      if (url === "./push/subscribe") {
        return new Promise<Response>((r) => {
          resolveSubscribe = (res) => {
            events.push("subscribe-settled");
            r(res);
          };
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    },
    configurable: true
  });
  storage.set("pi-sync-notifications", "on");

  try {
    const syncPromise = syncPushSubscription("tok");
    // Let /push/public-key, ready, and getSubscription resolve so POST /push/subscribe is in flight.
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.deepEqual(events, ["fetch:./push/public-key", "fetch:./push/subscribe"]);

    const unsubPromise = unsubscribePush("tok");
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    assert.equal(unsubscribedLocal, true);
    assert.equal(events.includes("fetch:./push/unsubscribe"), false, "no envía unsubscribe antes de que termine subscribe");

    resolveSubscribe(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    assert.equal(await syncPromise, false);
    await unsubPromise;
    assert.equal(isPushSubscriptionActive(), false);
    assert.deepEqual(events, [
      "fetch:./push/public-key",
      "fetch:./push/subscribe",
      "local-unsub",
      "subscribe-settled",
      "fetch:./push/unsubscribe"
    ]);
  } finally {
    Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: origNav, configurable: true });
    Object.defineProperty(globalThis, "localStorage", { value: origStorage, configurable: true });
    Object.defineProperty(globalThis, "Notification", { value: origNotif, configurable: true });
    Object.defineProperty(globalThis, "fetch", { value: origFetch, configurable: true });
  }
});

test("unsubscribePush skips stale POST /push/unsubscribe if a newer syncPushSubscription supersedes it", async () => {
  const storage = new Map<string, string>();
  const events: string[] = [];
  let resolveFirstSubscribe!: (res: Response) => void;
  let subscribeCount = 0;
  const origWindow = globalThis.window;
  const origNav = globalThis.navigator;
  const origStorage = globalThis.localStorage;
  const origNotif = globalThis.Notification;
  const origFetch = globalThis.fetch;

  const sub = {
    endpoint: "https://push.example/sub/2",
    toJSON: () => ({
      endpoint: "https://push.example/sub/2",
      keys: { p256dh: "AAAA", auth: "BBBB" }
    }),
    unsubscribe: async () => true
  };
  const reg = { pushManager: { getSubscription: async () => sub } };

  Object.defineProperty(globalThis, "window", { value: { PushManager: class {} }, configurable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: {
      serviceWorker: {
        ready: Promise.resolve(reg),
        getRegistration: async () => reg
      }
    },
    configurable: true
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); }
    },
    configurable: true
  });
  Object.defineProperty(globalThis, "Notification", { value: { permission: "granted" }, configurable: true });
  Object.defineProperty(globalThis, "fetch", {
    value: (url: string) => {
      events.push(`fetch:${url}`);
      if (url === "./push/public-key") {
        return Promise.resolve(new Response(JSON.stringify({ publicKey: "AQID" }), { status: 200 }));
      }
      if (url === "./push/subscribe") {
        subscribeCount += 1;
        if (subscribeCount === 1) {
          return new Promise<Response>((r) => { resolveFirstSubscribe = r; });
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    },
    configurable: true
  });
  storage.set("pi-sync-notifications", "on");

  try {
    const sync1 = syncPushSubscription("tok");
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    const unsub = unsubscribePush("tok");
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    const sync2 = syncPushSubscription("tok");
    resolveFirstSubscribe(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    assert.equal(await sync1, false);
    await unsub;
    assert.equal(await sync2, true);
    assert.equal(isPushSubscriptionActive(), true);
    assert.equal(events.includes("fetch:./push/unsubscribe"), false);
  } finally {
    Object.defineProperty(globalThis, "window", { value: origWindow, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: origNav, configurable: true });
    Object.defineProperty(globalThis, "localStorage", { value: origStorage, configurable: true });
    Object.defineProperty(globalThis, "Notification", { value: origNotif, configurable: true });
    Object.defineProperty(globalThis, "fetch", { value: origFetch, configurable: true });
  }
});

test("main.tsx and deploy.mjs wire notifications and Web Push without disturbing footer invariant", () => {
  const main = readFileSync(join(repoRoot, "client", "src", "main.tsx"), "utf8");
  assert.match(main, /NotificationToggle token=\{token\}/, "el rail renderiza el control de notificaciones con token");
  assert.match(main, /diffSessionNotifications/, "evalúa transiciones de sesión al recibir el agregado");
  assert.doesNotMatch(main, /isPushSubscriptionActive/, "no suprime alertas locales al haber Web Push");
  assert.match(main, /syncPushSubscription\(token\)/, "actualiza suscripción Web Push automáticamente");
  assert.match(main, /pi-sync-open-session/, "escucha clics en notificación enviados por el SW");
  assert.match(main, /get\("session"\)/, "abre la sesión al iniciar desde ?session=");

  const deploy = readFileSync(join(repoRoot, "client", "scripts", "deploy.mjs"), "utf8");
  assert.match(deploy, /addEventListener\("push"/, "el SW maneja eventos Web Push");
  assert.match(deploy, /addEventListener\("notificationclick"/, "el SW maneja notificationclick");
});
