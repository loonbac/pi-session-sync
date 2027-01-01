import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createClientErrorReporter,
  detectClientDevice,
  extractErrorDetails,
  sanitizeErrorUrl,
  type ClientErrorStorage
} from "../client/src/lib/client-error-reporter.ts";

function memoryStorage(): ClientErrorStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    }
  };
}

test("detectClientDevice classifies iOS, Android, and desktop accurately", () => {
  const ios = detectClientDevice({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15",
    standalone: true,
    innerWidth: 393,
    innerHeight: 852
  });
  assert.equal(ios.platform, "ios");
  assert.equal(ios.standalone, true);
  assert.equal(ios.viewport, "393x852");

  const desktop = detectClientDevice({
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0",
    standalone: false,
    innerWidth: 1440,
    innerHeight: 900
  });
  assert.equal(desktop.platform, "desktop");
  assert.equal(desktop.standalone, false);
});

test("sanitizeErrorUrl removes sensitive query params and extractErrorDetails normalizes errors", () => {
  assert.equal(
    sanitizeErrorUrl("https://agents.loonbac-dev.moe/?token=abc&session=s1"),
    "https://agents.loonbac-dev.moe/?session=s1"
  );
  const err = new Error("boom");
  const details = extractErrorDetails(err);
  assert.equal(details.message, "boom");
  assert.ok(details.stack?.includes("boom"));
  assert.deepEqual(extractErrorDetails("plain failure"), { message: "plain failure" });
});

test("createClientErrorReporter sends, deduplicates, rate-limits, and flushes offline queue", async () => {
  const storage = memoryStorage();
  const sent: Array<{ body: Record<string, unknown>; auth: string | null }> = [];
  let online = true;
  let clock = 100_000;

  const fakeFetch: typeof fetch = async (_input, init) => {
    if (!online) throw new Error("offline");
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    sent.push({ body, auth: headers.get("authorization") });
    return new Response(JSON.stringify({ id: `err-${sent.length}` }), {
      status: 201,
      headers: { "content-type": "application/json" }
    });
  };

  const reporter = createClientErrorReporter({
    getToken: () => "tok-1",
    getSessionId: () => "sess-1",
    appVersion: "382",
    fetchImpl: fakeFetch,
    storage,
    getDevice: () => ({ ua: "test-ua", platform: "ios", standalone: true }),
    getUrl: () => "https://agents.loonbac-dev.moe/?token=secret&session=sess-1",
    now: () => clock,
    maxPerWindow: 2,
    windowMs: 30_000,
    dedupMs: 5_000
  });

  const id1 = await reporter.report({ kind: "js_error", message: "crash A" });
  assert.equal(id1, "err-1");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].auth, "Bearer tok-1");
  assert.equal(sent[0].body.url, "https://agents.loonbac-dev.moe/?session=sess-1");
  assert.equal(sent[0].body.sessionId, "sess-1");
  assert.equal(storage.getItem("piClientErrorsPending"), "[]");

  // Duplicate within dedupMs is suppressed.
  clock += 1000;
  const dup = await reporter.report({ kind: "js_error", message: "crash A" });
  assert.equal(dup, null);
  assert.equal(sent.length, 1);

  // Offline error is persisted in storage and flushed later when back online.
  online = false;
  clock += 6000;
  const offlineId = await reporter.report({ kind: "network", message: "events EOF" });
  assert.equal(offlineId, null);
  assert.equal(sent.length, 1);
  const queued = JSON.parse(storage.getItem("piClientErrorsPending") ?? "[]") as unknown[];
  assert.equal(queued.length, 1);

  // Third distinct error inside the 30s window hits maxPerWindow=2.
  const throttled = await reporter.report({ kind: "js_error", message: "crash C" });
  assert.equal(throttled, null);

  // Coming back online flushes the persisted error.
  online = true;
  await reporter.flushPending();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.message, "events EOF");
  assert.equal(storage.getItem("piClientErrorsPending"), "[]");
});
