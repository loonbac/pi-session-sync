import test from "node:test";
import assert from "node:assert/strict";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify
} from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionPublish } from "../src/shared/types.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import { createSessionNotifier } from "../src/sync/notify-diff.js";
import {
  createPushSubscriptionStore,
  createVapidAuthHeader,
  createWebPushService,
  encryptWebPushPayload,
  generateVapidKeys,
  loadOrCreateVapidKeys,
  sendWebPushNotification,
  validatePushSubscription
} from "../src/sync/web-push.js";

function makeClientSubscription(endpoint = "https://push.example.test/sub/1") {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  return {
    ua,
    endpoint,
    keys: {
      p256dh: ua.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url")
    }
  };
}

/** Browser-side RFC 8188 + RFC 8291 decryption to prove real interoperability. */
function decryptWebPushBody(
  body: Buffer,
  ua: ReturnType<typeof createECDH>,
  authBase64Url: string
): Buffer {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  assert.equal(recordSize, 4096);
  const idLen = body.readUInt8(20);
  assert.equal(idLen, 65);
  const asPublic = body.subarray(21, 21 + idLen);
  const ciphertext = body.subarray(21 + idLen);
  const authSecret = Buffer.from(authBase64Url, "base64url");
  const uaPublic = ua.getPublicKey();

  const ecdhSecret = ua.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12));

  const tag = ciphertext.subarray(ciphertext.length - 16);
  const enc = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(enc), decipher.final()]);
  assert.equal(padded[padded.length - 1], 0x02, "RFC 8188 final record delimiter must be 0x02");
  return padded.subarray(0, padded.length - 1);
}

function makePublish(over: Partial<SessionPublish> = {}): SessionPublish {
  return {
    app: "pi-session-sync",
    sessionId: "s1",
    name: "demo",
    cwd: "/tmp/demo",
    provider: "test",
    model: "m1",
    activity: "idle",
    startedAt: 1,
    approvals: [],
    ...over
  };
}

test("loadOrCreateVapidKeys persists private 0600 file, reuses keys, and refuses corrupt file", () => {
  const dir = mkdtempSync(join(tmpdir(), "vapid-test-"));
  try {
    const file = join(dir, "vapid.json");
    const first = loadOrCreateVapidKeys(file, "https://github.com/loonbac/pi-session-sync");
    const mode = statSync(file).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(Buffer.from(first.publicKey, "base64url").length, 65);
    assert.equal(Buffer.from(first.privateKey, "base64url").length, 32);

    const second = loadOrCreateVapidKeys(file, "https://github.com/loonbac/pi-session-sync");
    assert.deepEqual(second, first);

    writeFileSync(file, "{not-json", "utf8");
    assert.throws(() => loadOrCreateVapidKeys(file, "https://github.com/loonbac/pi-session-sync"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createVapidAuthHeader produces a verifiable RFC 8292 ES256 JWT", () => {
  const keys = generateVapidKeys("mailto:test@example.com");
  const nowSec = 1_800_000_000;
  const headerVal = createVapidAuthHeader(keys, "https://web.push.apple.com/sub/abc", nowSec);
  const match = headerVal.match(/^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/);
  assert.ok(match);
  assert.equal(match[2], keys.publicKey);

  const [hdrB64, claimsB64, sigB64] = match[1].split(".");
  const hdr = JSON.parse(Buffer.from(hdrB64, "base64url").toString("utf8")) as { typ: string; alg: string };
  const claims = JSON.parse(Buffer.from(claimsB64, "base64url").toString("utf8")) as {
    aud: string;
    exp: number;
    sub: string;
  };
  assert.deepEqual(hdr, { typ: "JWT", alg: "ES256" });
  assert.equal(claims.aud, "https://web.push.apple.com");
  assert.equal(claims.exp, nowSec + 12 * 3600);
  assert.equal(claims.sub, "mailto:test@example.com");

  const pubBytes = Buffer.from(keys.publicKey, "base64url");
  const pubKeyObj = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: pubBytes.subarray(1, 33).toString("base64url"),
      y: pubBytes.subarray(33, 65).toString("base64url")
    },
    format: "jwk"
  });
  const ok = verify(
    "sha256",
    Buffer.from(`${hdrB64}.${claimsB64}`),
    { key: pubKeyObj, dsaEncoding: "ieee-p1363" },
    Buffer.from(sigB64, "base64url")
  );
  assert.equal(ok, true);
});

test("encryptWebPushPayload round-trips under RFC 8291 aes128gcm", () => {
  const client = makeClientSubscription();
  const original = JSON.stringify({
    kind: "approval",
    tag: "pi-approval:s1:a1",
    title: "demo necesita tu respuesta",
    body: "¿Aplicar el cambio?",
    sessionId: "s1"
  });
  const encrypted = encryptWebPushPayload(Buffer.from(original, "utf8"), client);
  const decrypted = decryptWebPushBody(encrypted, client.ua, client.keys.auth);
  assert.equal(decrypted.toString("utf8"), original);
});

test("validatePushSubscription enforces https and exact raw P-256 / auth lengths", () => {
  const valid = makeClientSubscription();
  assert.deepEqual(validatePushSubscription({ endpoint: valid.endpoint, keys: valid.keys }), {
    endpoint: valid.endpoint,
    keys: valid.keys
  });

  assert.equal(validatePushSubscription({ endpoint: "http://push.example.test/1", keys: valid.keys }), null);
  assert.equal(validatePushSubscription({ endpoint: "not-a-url", keys: valid.keys }), null);
  assert.equal(validatePushSubscription({ endpoint: valid.endpoint, keys: { p256dh: "abc", auth: valid.keys.auth } }), null);
  assert.equal(validatePushSubscription({ endpoint: valid.endpoint, keys: { p256dh: valid.keys.p256dh, auth: "abc" } }), null);
  assert.equal(validatePushSubscription({ endpoint: valid.endpoint, keys: { p256dh: Buffer.alloc(65, 2).toString("base64url"), auth: valid.keys.auth } }), null);
});

test("createPushSubscriptionStore persists with mode 0600, dedupes, and removes", () => {
  const dir = mkdtempSync(join(tmpdir(), "push-store-"));
  try {
    const file = join(dir, "push-subscriptions.json");
    const s1 = makeClientSubscription("https://push.example.test/1");
    const store = createPushSubscriptionStore(file, () => 1234);
    store.upsert({ endpoint: s1.endpoint, keys: s1.keys });
    store.upsert({ endpoint: s1.endpoint, keys: s1.keys });
    assert.equal(store.list().length, 1);
    assert.equal(statSync(file).mode & 0o777, 0o600);

    const reloaded = createPushSubscriptionStore(file);
    assert.equal(reloaded.list().length, 1);
    assert.equal(reloaded.list()[0].createdAt, 1234);

    assert.equal(reloaded.remove(s1.endpoint), true);
    assert.equal(reloaded.list().length, 0);
    assert.equal(createPushSubscriptionStore(file).list().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sendWebPushNotification sets urgency headers and marks 404/410 as gone", async () => {
  const keys = generateVapidKeys();
  const sub = makeClientSubscription();
  const seenHeaders: Array<Record<string, string>> = [];
  const fetchMock: typeof fetch = async (_url, init) => {
    seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
    return new Response(null, { status: seenHeaders.length === 1 ? 201 : 410 });
  };

  const first = await sendWebPushNotification(
    { endpoint: sub.endpoint, keys: sub.keys, createdAt: 1 },
    { kind: "done", tag: "t1", title: "ok", body: "done", sessionId: "s1" },
    keys,
    fetchMock
  );
  assert.deepEqual(first, { ok: true, status: 201, gone: false });
  assert.equal(seenHeaders[0].urgency, "normal");
  assert.equal(seenHeaders[0]["content-encoding"], "aes128gcm");
  assert.match(seenHeaders[0].authorization, /^vapid t=/);

  const second = await sendWebPushNotification(
    { endpoint: sub.endpoint, keys: sub.keys, createdAt: 1 },
    { kind: "approval", tag: "t2", title: "q", body: "ask", sessionId: "s1" },
    keys,
    fetchMock
  );
  assert.deepEqual(second, { ok: false, status: 410, gone: true });
  assert.equal(seenHeaders[1].urgency, "high");
});

test("createSessionNotifier mirrors Phase 1 transition rules and clears on retire", () => {
  const notifier = createSessionNotifier();

  assert.deepEqual(
    notifier.onPublish(makePublish({ activity: "thinking", approvals: [{ id: "old", summary: "existing", askedAt: 1 }] })),
    []
  );

  const approvalEvents = notifier.onPublish(
    makePublish({
      activity: "thinking",
      approvals: [
        { id: "old", summary: "existing", askedAt: 1 },
        { id: "new1", summary: "¿Continuar?", askedAt: 2 }
      ]
    })
  );
  assert.equal(approvalEvents.length, 1);
  assert.equal(approvalEvents[0].kind, "approval");
  assert.equal(approvalEvents[0].tag, "pi-approval:s1:new1");

  const doneEvents = notifier.onPublish(makePublish({ activity: "idle", approvals: [] }));
  assert.equal(doneEvents.length, 1);
  assert.equal(doneEvents[0].kind, "done");
  assert.equal(doneEvents[0].tag, "pi-done:s1");

  assert.deepEqual(notifier.onPublish(makePublish({ activity: "idle" })), []);

  const errEvents = notifier.onPublish(makePublish({ activity: "error" }));
  assert.equal(errEvents.length, 1);
  assert.equal(errEvents[0].kind, "error");
  assert.deepEqual(notifier.onPublish(makePublish({ activity: "error" })), []);

  notifier.onRetire("s1");
  assert.deepEqual(
    notifier.onPublish(makePublish({ activity: "idle", approvals: [{ id: "after", summary: "x", askedAt: 3 }] })),
    []
  );
});

test("daemon HTTP /push/* routes enforce auth, push without SSE clients, and prune 410 subscriptions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "push-srv-"));
  const received: Array<{ url: string; body: Buffer }> = [];
  let nextStatus = 201;

  const webPush = createWebPushService({
    vapidFilePath: join(dir, "vapid.json"),
    subscriptionsFilePath: join(dir, "push-subscriptions.json"),
    subject: "https://github.com/loonbac/pi-session-sync",
    fetchImpl: async (url, init) => {
      received.push({ url: String(url), body: Buffer.from(init?.body as Uint8Array) });
      return new Response(null, { status: nextStatus });
    }
  });

  const server = createSyncServer({
    registry: createSessionRegistry({ sessionTtlMs: 300_000 }),
    token: "secret-tok",
    webPush,
    presenceDir: join(dir, "presence"),
    sessionsDir: join(dir, "sessions")
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const authHeader = { authorization: "Bearer secret-tok" };

  try {
    // Unauthenticated requests are rejected with 401 regardless of HTTP method.
    assert.equal((await fetch(`${base}/push/public-key`)).status, 401);
    assert.equal((await fetch(`${base}/push/public-key`, { method: "POST" })).status, 401);
    assert.equal((await fetch(`${base}/push/subscribe`, { method: "GET" })).status, 401);
    assert.equal((await fetch(`${base}/push/subscribe`, { method: "POST", body: "{}" })).status, 401);
    assert.equal((await fetch(`${base}/push/unsubscribe`, { method: "GET" })).status, 401);
    assert.equal((await fetch(`${base}/push/unsubscribe`, { method: "POST", body: "{}" })).status, 401);
    assert.equal((await fetch(`${base}/push/public-key`, { method: "POST", headers: authHeader })).status, 405);
    assert.equal((await fetch(`${base}/push/subscribe`, { method: "GET", headers: authHeader })).status, 405);
    assert.equal((await fetch(`${base}/push/unsubscribe`, { method: "GET", headers: authHeader })).status, 405);

    const keyRes = await fetch(`${base}/push/public-key`, { headers: authHeader });
    assert.equal(keyRes.status, 200);
    const { publicKey } = (await keyRes.json()) as { publicKey: string };
    assert.equal(publicKey, webPush.publicKey);

    // Rejects invalid http:// subscription.
    const badRes = await fetch(`${base}/push/subscribe`, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "http://insecure.example/1", keys: { p256dh: "a", auth: "b" } })
    });
    assert.equal(badRes.status, 400);

    const sub = makeClientSubscription();
    const subRes = await fetch(`${base}/push/subscribe`, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys })
    });
    assert.equal(subRes.status, 200);
    assert.equal(webPush.store.list().length, 1);

    // Baseline publish (no SSE clients connected!) then transition thinking -> idle triggers push.
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify(makePublish({ activity: "thinking" }))
    });
    assert.equal(received.length, 0);

    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify(makePublish({ activity: "idle" }))
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(received.length, 1);
    const plain = JSON.parse(decryptWebPushBody(received[0].body, sub.ua, sub.keys.auth).toString("utf8")) as {
      kind: string;
      tag: string;
      sessionId: string;
    };
    assert.equal(plain.kind, "done");
    assert.equal(plain.tag, "pi-done:s1");
    assert.equal(plain.sessionId, "s1");

    // 410 Gone prunes the dead subscription automatically.
    nextStatus = 410;
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify(makePublish({ activity: "error" }))
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(webPush.store.list().length, 0);

    // Re-subscribe and explicitly unsubscribe.
    await fetch(`${base}/push/subscribe`, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys })
    });
    assert.equal(webPush.store.list().length, 1);
    const unsubRes = await fetch(`${base}/push/unsubscribe`, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint })
    });
    assert.equal(unsubRes.status, 200);
    assert.equal(webPush.store.list().length, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadOrCreateVapidKeys applies the configured subject over the stored subject", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-vapid-subj-"));
  const filePath = join(dir, "vapid.json");
  try {
    const first = loadOrCreateVapidKeys(filePath, "mailto:old@example.com");
    const second = loadOrCreateVapidKeys(filePath, "mailto:new@example.com");
    assert.equal(second.publicKey, first.publicKey);
    assert.equal(second.privateKey, first.privateKey);
    assert.equal(second.subject, "mailto:new@example.com");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("push subscribe/unsubscribe return 500 and roll back when store persistence throws", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-push-fail-"));
  const sub = makeClientSubscription();
  const baseService = createWebPushService({
    vapidFilePath: join(dir, "vapid.json"),
    subscriptionsFilePath: join(dir, "subs.json"),
    subject: "mailto:ops@example.com"
  });
  let failPersist = true;
  const registry = createSessionRegistry();
  const server = createSyncServer({
    token: "tok",
    registry,
    webPush: {
      ...baseService,
      store: {
        list: () => baseService.store.list(),
        upsert: (s) => { if (failPersist) throw new Error("ENOSPC"); return baseService.store.upsert(s); },
        remove: (e) => { if (failPersist) throw new Error("ENOSPC"); return baseService.store.remove(e); }
      }
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const auth = { Authorization: "Bearer tok", "content-type": "application/json" };
  try {
    const subFail = await fetch(`http://127.0.0.1:${port}/push/subscribe`, {
      method: "POST", headers: auth, body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys })
    });
    assert.equal(subFail.status, 500);
    failPersist = false;
    assert.equal((await fetch(`http://127.0.0.1:${port}/push/subscribe`, {
      method: "POST", headers: auth, body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys })
    })).status, 200);
    failPersist = true;
    const unsubFail = await fetch(`http://127.0.0.1:${port}/push/unsubscribe`, {
      method: "POST", headers: auth, body: JSON.stringify({ endpoint: sub.endpoint })
    });
    assert.equal(unsubFail.status, 500);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    rmSync(dir, { recursive: true, force: true });
  }
});
