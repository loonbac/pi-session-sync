import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import {
  createQuotaTracker,
  loadOpenCodeGoKey,
  loadWorkbuddyAuth,
  parseAgyUsage,
  parseOpenCodeGoUsage,
  parseWorkbuddyCredits
} from "../src/sync/quota-tracker.js";
import type { QuotaSnapshot, SessionSnapshot } from "../src/shared/types.js";

const REAL_OPENCODE_SAMPLE = JSON.stringify({
  usage: {
    rolling: { status: "ok", percent: 14, resetsAt: "2026-12-26T08:00:00Z" },
    weekly: { status: "ok", percent: 28, resetsAt: "2026-12-29T00:00:00Z" },
    monthly: { status: "rate-limited", percent: 100, resetsAt: "2027-01-01T00:00:00Z" }
  }
});

const REAL_WORKBUDDY_SAMPLE = JSON.stringify({
  data: {
    Response: {
      Data: {
        Accounts: [
          {
            PackageName: "Free Trial Pack",
            CycleCapacitySize: 500,
            CycleCapacityRemain: 125,
            CycleCapacityUsed: 375
          },
          {
            PackageName: "Bonus Pack",
            CapacitySize: 100,
            CapacityRemain: 40
          }
        ]
      }
    }
  }
});

const REAL_AGY_SAMPLE = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t49%\t2026-12-27T09:54:21Z",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.6791465878486633,
              reset_time: "2026-12-26T07:51:54Z"
            },
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4865863025188446,
              reset_time: "2026-12-27T09:54:21Z"
            },
            {
              id: "gemini-unknown",
              name: "Ignored",
              window: "monthly",
              remaining_fraction: 0.5
            }
          ]
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1.4,
              reset_time: "2026-12-28T18:13:35Z"
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: -0.2
            }
          ]
        }
      ]
    }
  }
});

function fakeTimers() {
  let nextId = 1;
  const tasks = new Map<number, { at: number; cb: () => void }>();
  let currentTime = 1_000_000;

  return {
    now: () => currentTime,
    setTimeoutFn: (cb: () => void, ms: number) => {
      const id = nextId++;
      tasks.set(id, { at: currentTime + ms, cb });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (timer: ReturnType<typeof setTimeout>) => {
      tasks.delete(timer as unknown as number);
    },
    pendingCount: () => tasks.size,
    async advanceBy(ms: number) {
      const target = currentTime + ms;
      while (true) {
        let nextEntry: { id: number; at: number; cb: () => void } | null = null;
        for (const [id, entry] of tasks) {
          if (entry.at <= target && (nextEntry === null || entry.at < nextEntry.at)) {
            nextEntry = { id, at: entry.at, cb: entry.cb };
          }
        }
        if (nextEntry === null) break;
        tasks.delete(nextEntry.id);
        currentTime = nextEntry.at;
        nextEntry.cb();
        await new Promise((resolve) => setImmediate(resolve));
      }
      currentTime = target;
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
}

function makeSession(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    app: "pi-session-sync",
    sessionId: "sess-1",
    name: "Session 1",
    cwd: "/tmp/repo",
    provider: "antigravity-acp",
    model: "gemini-helium",
    activity: "idle",
    startedAt: 100,
    approvals: [],
    lastSeen: 1_000,
    ...overrides
  };
}

describe("parseAgyUsage", () => {
  it("parses real agy 1.6.4 payload, clamps fractions, orders weekly before 5h, ignores unknown windows, handles missing reset_time", () => {
    const groups = parseAgyUsage(REAL_AGY_SAMPLE);
    assert.equal(groups.length, 2);

    assert.equal(groups[0].id, "gemini");
    assert.equal(groups[0].label, "Gemini");
    assert.deepEqual(
      groups[0].buckets.map((b) => b.window),
      ["weekly", "5h"]
    );
    assert.equal(groups[0].buckets[0].remainingFraction, 0.4865863025188446);
    assert.equal(groups[0].buckets[0].resetTime, "2026-12-27T09:54:21Z");
    assert.equal(groups[0].buckets[1].remainingFraction, 0.6791465878486633);

    assert.equal(groups[1].id, "claude");
    assert.equal(groups[1].label, "Claude / GPT");
    assert.equal(groups[1].buckets[0].remainingFraction, 1);
    assert.equal(groups[1].buckets[1].remainingFraction, 0);
    assert.equal("resetTime" in groups[1].buckets[1], false);
  });

  it("rejects invalid JSON, non-SUCCESS status, and empty groups", () => {
    assert.throws(() => parseAgyUsage("{"), /Invalid agy usage JSON/);
    assert.throws(
      () => parseAgyUsage(JSON.stringify({ status: "ERROR", command: { data: { groups: [] } } })),
      /status ERROR/
    );
    assert.throws(
      () => parseAgyUsage(JSON.stringify({ status: "SUCCESS", command: { data: { groups: [] } } })),
      /no supported quota groups/
    );
  });
});

describe("parseOpenCodeGoUsage", () => {
  it("converts used percent to remainingFraction, maps rate-limited to 0, and sorts monthly -> weekly -> 5h", () => {
    const groups = parseOpenCodeGoUsage(REAL_OPENCODE_SAMPLE);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].id, "opencode-go");
    assert.equal(groups[0].label, "OpenCode Go");
    assert.deepEqual(
      groups[0].buckets.map((b) => b.window),
      ["monthly", "weekly", "5h"]
    );
    assert.equal(groups[0].buckets[0].remainingFraction, 0);
    assert.equal(groups[0].buckets[0].resetTime, "2027-01-01T00:00:00Z");
    assert.equal(Math.round(groups[0].buckets[1].remainingFraction * 100), 72);
    assert.equal(Math.round(groups[0].buckets[2].remainingFraction * 100), 86);
  });

  it("rejects invalid JSON and missing/empty usage object", () => {
    assert.throws(() => parseOpenCodeGoUsage("{"), /Invalid OpenCode Go usage JSON/);
    assert.throws(() => parseOpenCodeGoUsage(JSON.stringify({})), /missing usage object/);
    assert.throws(
      () => parseOpenCodeGoUsage(JSON.stringify({ usage: { weekly: { status: "unknown" } } })),
      /no supported quota windows/
    );
  });
});

describe("loadOpenCodeGoKey", () => {
  it("prefers PI_SYNC_OPENCODE_GO_KEY over auth.json and reads opencode-go.key safely", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-sync-oc-auth-"));
    const authFile = join(dir, "auth.json");
    writeFileSync(authFile, JSON.stringify({ "opencode-go": { key: "fake-key-from-file" } }), "utf8");
    try {
      assert.equal(await loadOpenCodeGoKey(authFile, {}), "fake-key-from-file");
      assert.equal(
        await loadOpenCodeGoKey(authFile, { PI_SYNC_OPENCODE_GO_KEY: "fake-key-from-env" }),
        "fake-key-from-env"
      );
      assert.equal(await loadOpenCodeGoKey(join(dir, "missing.json"), {}), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("parseWorkbuddyCredits", () => {
  it("reads cycle counters and falls back to plain capacity without inventing resetTime", () => {
    const groups = parseWorkbuddyCredits(REAL_WORKBUDDY_SAMPLE);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].id, "workbuddy");
    assert.equal(groups[0].label, "WorkBuddy");
    assert.equal(groups[0].buckets.length, 2);

    assert.equal(groups[0].buckets[0].window, "pack");
    assert.equal(groups[0].buckets[0].name, "Free Trial Pack");
    assert.equal(groups[0].buckets[0].remaining, 125);
    assert.equal(groups[0].buckets[0].limit, 500);
    assert.equal(groups[0].buckets[0].remainingFraction, 0.25);
    assert.equal("resetTime" in groups[0].buckets[0], false);

    assert.equal(groups[0].buckets[1].name, "Bonus Pack");
    assert.equal(groups[0].buckets[1].remaining, 40);
    assert.equal(groups[0].buckets[1].limit, 100);
    assert.equal(groups[0].buckets[1].remainingFraction, 0.4);
  });

  it("rejects invalid JSON, missing Accounts, and empty pack list", () => {
    assert.throws(() => parseWorkbuddyCredits("{"), /Invalid WorkBuddy usage JSON/);
    assert.throws(() => parseWorkbuddyCredits(JSON.stringify({ data: {} })), /missing data\.Response\.Data\.Accounts/);
    assert.throws(
      () => parseWorkbuddyCredits(JSON.stringify({ data: { Response: { Data: { Accounts: [] } } } })),
      /no account packs/
    );
  });
});

describe("loadWorkbuddyAuth", () => {
  it("supports both { auth, account } and { version, credential } shapes safely", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-sync-wb-auth-"));
    const authA = join(dir, "auth-a.json");
    const authB = join(dir, "auth-b.json");
    writeFileSync(
      authA,
      JSON.stringify({ auth: { accessToken: "fake-tok-a", expiresAtMs: 9999999999999 }, account: { uid: "uid-a" } }),
      "utf8"
    );
    writeFileSync(
      authB,
      JSON.stringify({ version: 1, credential: { accessToken: "fake-tok-b", uid: "uid-b" } }),
      "utf8"
    );
    try {
      const a = await loadWorkbuddyAuth(authA, {});
      assert.deepEqual(a, { accessToken: "fake-tok-a", uid: "uid-a", expiresAtMs: 9999999999999 });
      const b = await loadWorkbuddyAuth(authB, {});
      assert.deepEqual(b, { accessToken: "fake-tok-b", uid: "uid-b" });
      assert.equal(await loadWorkbuddyAuth(join(dir, "missing.json"), {}), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("createQuotaTracker", () => {
  it("deduplicates concurrent refresh calls (single-flight)", async () => {
    let runs = 0;
    let resolveRun!: (value: string) => void;
    const tracker = createQuotaTracker({
      runner: () => {
        runs += 1;
        return new Promise<string>((resolve) => {
          resolveRun = resolve;
        });
      },
      opencodeRunner: async () => REAL_OPENCODE_SAMPLE,
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE
    });

    const p1 = tracker.refresh();
    const p2 = tracker.refresh();
    const p3 = tracker.refresh();
    assert.equal(runs, 1);

    resolveRun(REAL_AGY_SAMPLE);
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.providers.antigravity.kind, "ok");
    assert.deepEqual(r1, r2);
    assert.deepEqual(r2, r3);
    tracker.dispose();
  });

  it("enforces minimum cooldown between successful refreshes", async () => {
    const timers = fakeTimers();
    let runs = 0;
    const tracker = createQuotaTracker({
      now: timers.now,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      minCooldownMs: 60_000,
      runner: async () => {
        runs += 1;
        return REAL_AGY_SAMPLE;
      },
      opencodeRunner: async () => REAL_OPENCODE_SAMPLE,
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE
    });

    await tracker.refresh();
    assert.equal(runs, 1);

    await timers.advanceBy(30_000);
    await tracker.refresh();
    assert.equal(runs, 1);

    await timers.advanceBy(30_000);
    await tracker.refresh();
    assert.equal(runs, 2);
    tracker.dispose();
  });

  it("isolates OpenCode Go failures/401 from Antigravity and debounces opencode active -> idle independently", async () => {
    const timers = fakeTimers();
    let agyRuns = 0;
    let ocRuns = 0;
    const tracker = createQuotaTracker({
      now: timers.now,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      random: () => 0.5,
      minCooldownMs: 60_000,
      baseIntervalMs: 180_000,
      jitterMs: 0,
      postTurnDebounceMs: 12_000,
      opencodeApiKey: "fake-test-key",
      opencodeFetch: (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch,
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE,
      runner: async () => {
        agyRuns += 1;
        return REAL_AGY_SAMPLE;
      }
    });

    const first = await tracker.refresh();
    assert.equal(first.providers.antigravity.kind, "ok");
    assert.equal(first.providers.opencode.kind, "error");
    if (first.providers.opencode.kind === "error") {
      assert.match(first.providers.opencode.error, /HTTP 401/);
      assert.equal(first.providers.opencode.error.includes("fake-test-key"), false);
    }
    tracker.dispose();

    const tracker2 = createQuotaTracker({
      now: timers.now,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      random: () => 0.5,
      minCooldownMs: 60_000,
      baseIntervalMs: 180_000,
      jitterMs: 0,
      postTurnDebounceMs: 12_000,
      runner: async () => {
        agyRuns += 1;
        return REAL_AGY_SAMPLE;
      },
      opencodeRunner: async () => {
        ocRuns += 1;
        return REAL_OPENCODE_SAMPLE;
      },
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE
    });
    const prevAgy = agyRuns;
    tracker2.addSubscriber();
    await timers.advanceBy(0);
    assert.equal(agyRuns, prevAgy + 1);
    assert.equal(ocRuns, 1);

    await timers.advanceBy(65_000);
    tracker2.observeSessions([makeSession({ sessionId: "oc-1", provider: "opencode-go", activity: "thinking" })]);
    tracker2.observeSessions([makeSession({ sessionId: "oc-1", provider: "opencode-go", activity: "idle" })]);
    await timers.advanceBy(12_000);
    assert.equal(ocRuns, 2);
    assert.equal(agyRuns, prevAgy + 1);
    tracker2.dispose();
  });

  it("preserves last valid groups as stale on failure and escalates backoff 2m -> 5m -> 15m", async () => {
    const timers = fakeTimers();
    let runs = 0;
    let shouldFail = false;
    const tracker = createQuotaTracker({
      now: timers.now,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      minCooldownMs: 60_000,
      backoffMs: [120_000, 300_000, 900_000],
      runner: async () => {
        runs += 1;
        if (shouldFail) throw new Error("network down");
        return REAL_AGY_SAMPLE;
      },
      opencodeRunner: async () => REAL_OPENCODE_SAMPLE,
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE
    });

    // Failure before any success -> error
    shouldFail = true;
    const first = await tracker.refresh();
    assert.equal(first.providers.antigravity.kind, "error");
    assert.equal(runs, 1);

    // Still inside 2m backoff
    await timers.advanceBy(119_000);
    await tracker.refresh();
    assert.equal(runs, 1);

    // After 2m backoff -> succeeds
    await timers.advanceBy(1_000);
    shouldFail = false;
    const recovered = await tracker.refresh();
    assert.equal(recovered.providers.antigravity.kind, "ok");
    assert.equal(runs, 2);

    // Cooldown elapsed -> fails -> transitions to stale keeping groups
    await timers.advanceBy(60_000);
    shouldFail = true;
    const stale = await tracker.refresh();
    assert.equal(stale.providers.antigravity.kind, "stale");
    if (stale.providers.antigravity.kind === "stale") {
      assert.equal(stale.providers.antigravity.groups.length, 2);
      assert.match(stale.providers.antigravity.error, /network down/);
    }
    assert.equal(runs, 3);

    // First failure after reset -> 2m backoff
    await timers.advanceBy(119_000);
    await tracker.refresh();
    assert.equal(runs, 3);
    await timers.advanceBy(1_000);
    await tracker.refresh();
    assert.equal(runs, 4);

    // Second consecutive failure -> 5m backoff
    await timers.advanceBy(299_000);
    await tracker.refresh();
    assert.equal(runs, 4);
    await timers.advanceBy(1_000);
    await tracker.refresh();
    assert.equal(runs, 5);

    // Third consecutive failure -> 15m backoff cap
    await timers.advanceBy(899_000);
    await tracker.refresh();
    assert.equal(runs, 5);
    await timers.advanceBy(1_000);
    await tracker.refresh();
    assert.equal(runs, 6);

    tracker.dispose();
  });

  it("does zero background work when subscriber count is 0 and debounces antigravity active -> idle only when subscribed", async () => {
    const timers = fakeTimers();
    let runs = 0;
    const tracker = createQuotaTracker({
      now: timers.now,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      random: () => 0.5,
      minCooldownMs: 60_000,
      baseIntervalMs: 180_000,
      jitterMs: 10_000,
      postTurnDebounceMs: 12_000,
      runner: async () => {
        runs += 1;
        return REAL_AGY_SAMPLE;
      },
      opencodeRunner: async () => REAL_OPENCODE_SAMPLE,
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE
    });

    tracker.observeSessions([makeSession({ activity: "thinking" })]);
    tracker.observeSessions([makeSession({ activity: "idle" })]);
    await timers.advanceBy(300_000);
    assert.equal(runs, 0);
    assert.equal(timers.pendingCount(), 0);

    // Subscribing triggers one immediate refresh from idle
    tracker.addSubscriber();
    await timers.advanceBy(0);
    assert.equal(runs, 1);

    // Wait past cooldown, non-antigravity transition does not trigger refresh
    await timers.advanceBy(65_000);
    tracker.observeSessions([makeSession({ sessionId: "other", provider: "anthropic", activity: "thinking" })]);
    tracker.observeSessions([makeSession({ sessionId: "other", provider: "anthropic", activity: "idle" })]);
    await timers.advanceBy(15_000);
    assert.equal(runs, 1);

    // Antigravity active -> idle triggers debounced refresh after 12s
    tracker.observeSessions([makeSession({ activity: "thinking" })]);
    tracker.observeSessions([makeSession({ activity: "idle" })]);
    await timers.advanceBy(11_000);
    assert.equal(runs, 1);
    await timers.advanceBy(1_000);
    assert.equal(runs, 2);

    // Removing the last subscriber cancels periodic and debounce timers
    tracker.removeSubscriber();
    assert.equal(timers.pendingCount(), 0);
    await timers.advanceBy(300_000);
    assert.equal(runs, 2);
    tracker.dispose();
  });

  it("enforces subprocess timeout and kills hung command", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-sync-quota-timeout-"));
    const script = join(dir, "fake-agy");
    writeFileSync(script, "#!/bin/sh\nsleep 10\n", "utf8");
    chmodSync(script, 0o755);

    const hung = createQuotaTracker({
      agyBin: script,
      timeoutMs: 120,
      opencodeRunner: async () => REAL_OPENCODE_SAMPLE,
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE
    });
    const started = Date.now();
    try {
      const failed = await hung.refresh();
      assert.equal(failed.providers.antigravity.kind, "error");
      if (failed.providers.antigravity.kind === "error") {
        assert.match(failed.providers.antigravity.error, /timed out after 120ms/);
      }
        assert.ok(Date.now() - started < 3_000);
    } finally {
      hung.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports expired WorkBuddy credentials without calling fetch or leaking the token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-sync-wb-exp-"));
    const authFile = join(dir, ".workbuddy-auth.json");
    writeFileSync(
      authFile,
      JSON.stringify({ auth: { accessToken: "secret-wb-token", expiresAtMs: 1_000 }, account: { uid: "wb-1" } }),
      "utf8"
    );
    let fetchCalled = false;
    const tracker = createQuotaTracker({
      now: () => 5_000,
      runner: async () => REAL_AGY_SAMPLE,
      opencodeRunner: async () => REAL_OPENCODE_SAMPLE,
      workbuddyAuthPath: authFile,
      workbuddyFetch: (async () => {
        fetchCalled = true;
        return new Response(REAL_WORKBUDDY_SAMPLE, { status: 200 });
      }) as unknown as typeof fetch
    });
    try {
      const snap = await tracker.refresh();
      assert.equal(fetchCalled, false);
      assert.equal(snap.providers.antigravity.kind, "ok");
      assert.equal(snap.providers.opencode.kind, "ok");
      assert.equal(snap.providers.workbuddy.kind, "error");
      if (snap.providers.workbuddy.kind === "error") {
        assert.match(snap.providers.workbuddy.error, /expired/i);
        assert.equal(snap.providers.workbuddy.error.includes("secret-wb-token"), false);
      }
    } finally {
      tracker.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("quota HTTP and SSE routes", () => {
  it("requires auth for /quota and /quota/refresh, serves snapshots, and broadcasts SSE event: quota", async () => {
    const token = "test-quota-token";
    let runs = 0;
    const tracker = createQuotaTracker({
      minCooldownMs: 0,
      baseIntervalMs: 600_000,
      runner: async () => {
        runs += 1;
        return REAL_AGY_SAMPLE;
      },
      opencodeRunner: async () => REAL_OPENCODE_SAMPLE,
      workbuddyRunner: async () => REAL_WORKBUDDY_SAMPLE
    });
    const registry = createSessionRegistry({ sessionTtlMs: 60_000 });
    const server = createSyncServer({ registry, token, quotaTracker: tracker });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const unauthGet = await fetch(`${base}/quota`);
      assert.equal(unauthGet.status, 401);

      const unauthPost = await fetch(`${base}/quota/refresh`, { method: "POST" });
      assert.equal(unauthPost.status, 401);

      // Legacy SSE clients without ?quota=1 must never receive event: quota frames.
      const legacyEvents: string[] = [];
      const legacyController = new AbortController();
      const legacyReq = http.get(
        `${base}/events`,
        { headers: { Authorization: `Bearer ${token}` }, signal: legacyController.signal },
        (res) => {
          assert.equal(res.statusCode, 200);
          let buffer = "";
          res.on("data", (chunk: Buffer) => {
            buffer += chunk.toString("utf8");
            const blocks = buffer.split("\n\n");
            buffer = blocks.pop() ?? "";
            for (const block of blocks) {
              const eventLine = block.split("\n").find((l) => l.startsWith("event:"));
              if (eventLine) legacyEvents.push(eventLine.slice(6).trim());
            }
          });
        }
      );
      legacyReq.on("error", () => {});

      const sseEvents: QuotaSnapshot[] = [];
      const sseController = new AbortController();
      const ssePromise = new Promise<void>((resolve, reject) => {
        const req = http.get(
          `${base}/events?quota=1`,
          { headers: { Authorization: `Bearer ${token}` }, signal: sseController.signal },
          (res) => {
            assert.equal(res.statusCode, 200);
            let buffer = "";
            res.on("data", (chunk: Buffer) => {
              buffer += chunk.toString("utf8");
              const blocks = buffer.split("\n\n");
              buffer = blocks.pop() ?? "";
              for (const block of blocks) {
                const lines = block.split("\n");
                const eventLine = lines.find((l) => l.startsWith("event:"));
                const dataLine = lines.find((l) => l.startsWith("data:"));
                if (eventLine?.slice(6).trim() === "quota" && dataLine) {
                  sseEvents.push(JSON.parse(dataLine.slice(5).trim()) as QuotaSnapshot);
                  if (sseEvents.some((e) => e.providers.antigravity.kind === "ok")) {
                    resolve();
                  }
                }
              }
            });
          }
        );
        req.on("error", (err) => {
          if ((err as { name?: string }).name === "AbortError") resolve();
          else reject(err);
        });
      });

      const refreshRes = await fetch(`${base}/quota/refresh`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(refreshRes.status, 200);
      const refreshed = (await refreshRes.json()) as QuotaSnapshot;
      assert.equal(refreshed.providers.antigravity.kind, "ok");

      const getRes = await fetch(`${base}/quota`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(getRes.status, 200);
      const current = (await getRes.json()) as QuotaSnapshot;
      assert.equal(current.providers.antigravity.kind, "ok");
      assert.ok(runs >= 1);

      await Promise.race([
        ssePromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out waiting for quota SSE")), 3_000))
      ]);
      assert.ok(sseEvents.some((e) => e.providers.antigravity.kind === "ok"));
      assert.equal(legacyEvents.includes("quota"), false);
      assert.ok(legacyEvents.includes("sessions"));
      legacyController.abort();
      sseController.abort();
    } finally {
      tracker.dispose();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    }
  });
});
