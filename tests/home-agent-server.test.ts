import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer, resumePersistentHomeSessions } from "../src/sync/server.js";
import { SessionManagerError, type ManagedSessionInfo, type SessionManager } from "../src/sync/session-manager.js";

const TOKEN = "test-token-home-agent";
const AUTH = { authorization: `Bearer ${TOKEN}` };

interface StartCall {
  workspaceId: string;
  path: string;
  resumeSessionId?: string;
}

function createMockManager(options: { failStart?: boolean } = {}): SessionManager & { started: StartCall[] } {
  const live: ManagedSessionInfo[] = [];
  const started: StartCall[] = [];
  let counter = 0;
  return {
    started,
    async start(input) {
      started.push(input);
      if (options.failStart) {
        throw new SessionManagerError("spawn_failed", "boom");
      }
      const sessionId = input.resumeSessionId ?? `home-session-${++counter}`;
      live.push({ sessionId, workspaceId: input.workspaceId, path: input.path, startedAt: Date.now() });
      return { sessionId, workspaceId: input.workspaceId, mode: input.resumeSessionId ? "resume" : "new" };
    },
    async stop(sessionId) {
      const index = live.findIndex((s) => s.sessionId === sessionId);
      if (index >= 0) live.splice(index, 1);
    },
    async stopAll() {
      live.length = 0;
    },
    list() {
      return [...live];
    }
  };
}

async function withServer(
  run: (base: string, manager: ReturnType<typeof createMockManager>) => Promise<void>,
  options: { failStart?: boolean; withManager?: boolean; sessionsDir?: string } = {}
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-home-agent-"));
  const manager = createMockManager(options);
  const server = createSyncServer({
    registry: createSessionRegistry({ sessionTtlMs: 60_000 }),
    token: TOKEN,
    homeAgentFile: join(dir, "home-agent.json"),
    ...(options.sessionsDir ? { sessionsDir: options.sessionsDir } : {}),
    ...(options.withManager === false ? {} : { sessionManager: manager })
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(base, manager);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    rmSync(dir, { recursive: true, force: true });
  }
}

test("home agent: first start spawns fresh in homedir with workspaceId home and persists the id", async () => {
  await withServer(async (base, manager) => {
    const before = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
      sessionId: string | null;
      live: boolean;
    };
    assert.deepEqual(before, { sessionId: null, live: false, conversations: [] });

    const started = await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
    assert.equal(started.status, 200);
    const body = (await started.json()) as { sessionId: string; workspaceId: string; mode: string };
    assert.equal(body.sessionId, "home-session-1");
    assert.equal(body.mode, "new");
    assert.equal(manager.started.length, 1);
    assert.equal(manager.started[0]?.workspaceId, "home");
    assert.equal(manager.started[0]?.path, homedir());
    assert.equal(manager.started[0]?.resumeSessionId, undefined);

    const after = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
      sessionId: string | null;
      live: boolean;
    };
    assert.deepEqual(after, {
      sessionId: "home-session-1",
      live: true,
      conversations: [
        { sessionId: "home-session-1", live: true, name: "Conversación anterior", updatedAt: 0, mode: "persistent" }
      ]
    });
  });
});

test("home agent: start while live is idempotent and does not spawn again", async () => {
  await withServer(async (base, manager) => {
    const first = await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
    assert.equal(first.status, 200);
    const second = await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
    assert.equal(second.status, 200);
    const body = (await second.json()) as { sessionId: string; mode: string };
    assert.equal(body.sessionId, "home-session-1");
    assert.equal(body.mode, "resume");
    assert.equal(manager.started.length, 1, "no duplicate spawn while live");
  });
});

test("home agent: after the session dies, start resumes the persisted id", async () => {
  await withServer(async (base, manager) => {
    await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
    await manager.stop("home-session-1");

    const status = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
      sessionId: string | null;
      live: boolean;
    };
    assert.deepEqual(status, {
      sessionId: "home-session-1",
      live: false,
      conversations: [{ sessionId: "home-session-1", live: false, name: "Conversación anterior", updatedAt: 0, mode: "persistent" }]
    });

    const restarted = await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
    assert.equal(restarted.status, 200);
    assert.equal(manager.started.length, 2);
    assert.equal(manager.started[1]?.resumeSessionId, "home-session-1");
  });
});

test("home agent: a failed first spawn persists nothing", async () => {
  await withServer(
    async (base) => {
      const res = await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
      assert.equal(res.status, 500);
      assert.deepEqual(await res.json(), { error: "spawn_failed" });
      const status = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
        sessionId: string | null;
        live: boolean;
      };
      assert.deepEqual(status, { sessionId: null, live: false, conversations: [] });
    },
    { failStart: true }
  );
});

test("home agent: without a session manager both routes answer 503", async () => {
  await withServer(
    async (base) => {
      const statusRes = await fetch(`${base}/home-agent`, { headers: AUTH });
      assert.equal(statusRes.status, 503);
      const startRes = await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
      assert.equal(startRes.status, 503);
    },
    { withManager: false }
  );
});

test("home agent: fresh creates a new conversation, resume by id reopens it, unknown id 404s", async () => {
  await withServer(async (base, manager) => {
    const first = (await (await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH })).json()) as {
      sessionId: string;
    };
    assert.equal(first.sessionId, "home-session-1");

    const freshRes = await fetch(`${base}/home-agent/start`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ fresh: true })
    });
    assert.equal(freshRes.status, 200);
    const fresh = (await freshRes.json()) as { sessionId: string; mode: string };
    assert.equal(fresh.sessionId, "home-session-2");
    assert.equal(fresh.mode, "new");
    assert.equal(manager.started[1]?.resumeSessionId, undefined);

    const status = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
      sessionId: string;
      conversations: Array<{ sessionId: string; live: boolean }>;
    };
    assert.equal(status.sessionId, "home-session-2");
    assert.deepEqual(
      status.conversations.map((c) => c.sessionId),
      ["home-session-2", "home-session-1"]
    );

    const resumedRes = await fetch(`${base}/home-agent/start`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ resumeSessionId: "home-session-1" })
    });
    assert.equal(resumedRes.status, 200);
    assert.equal(manager.started.length, 2, "already-live resume does not spawn again");
    const afterResume = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
      sessionId: string;
    };
    assert.equal(afterResume.sessionId, "home-session-1");

    const unknown = await fetch(`${base}/home-agent/start`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ resumeSessionId: "nope" })
    });
    assert.equal(unknown.status, 404);
  });
});

test("home agent: /sessions annotates persisted free sessions with homeAgent only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-home-annotate-"));
  const file = join(dir, "home-agent.json");
  writeFileSync(file, JSON.stringify({ sessionId: "free-1", sessionIds: ["free-1"] }), "utf8");
  const registry = createSessionRegistry({ sessionTtlMs: 60_000 });
  const publish = (sessionId: string) =>
    registry.publish({
      app: "pi-session-sync",
      sessionId,
      name: sessionId,
      cwd: "/home/loonbac",
      provider: "test",
      model: "test",
      activity: "idle",
      startedAt: 1,
      approvals: []
    });
  publish("free-1");
  publish("pc-1");
  const server = createSyncServer({
    registry,
    token: TOKEN,
    homeAgentFile: file,
    sessionManager: createMockManager()
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const body = (await (await fetch(`${base}/sessions`, { headers: AUTH })).json()) as {
      sessions: Array<{ sessionId: string; homeAgent?: boolean }>;
    };
    const byId = new Map(body.sessions.map((s) => [s.sessionId, s.homeAgent]));
    assert.equal(byId.get("free-1"), true);
    assert.notEqual(byId.get("pc-1"), true);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("home agent: state file presence marks a successful first start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-home-agent-file-"));
  const manager = createMockManager();
  const server = createSyncServer({
    registry: createSessionRegistry({ sessionTtlMs: 60_000 }),
    token: TOKEN,
    homeAgentFile: join(dir, "home-agent.json"),
    sessionManager: manager
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal(existsSync(join(dir, "home-agent.json")), false);
    await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
    assert.equal(existsSync(join(dir, "home-agent.json")), true);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("home agent: offline conversations carry transcript name/date so Inicio lists them as recent", async () => {
  const sessionsDir = mkdtempSync(join(tmpdir(), "pi-sync-home-sessions-"));
  try {
    const projectDir = join(sessionsDir, "proj");
    mkdirSync(projectDir, { recursive: true });
    const lines = [
      JSON.stringify({ type: "session", cwd: homedir(), id: "home-session-1" }),
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "2026-01-01T00:00:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "Planea mi semana por favor" }] }
      })
    ];
    writeFileSync(
      join(projectDir, "2026-01-01T00-00-00_home-session-1.jsonl"),
      `${lines.join("\n")}\n`,
      "utf8"
    );
    await withServer(
      async (base) => {
        const started = await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
        assert.equal(started.status, 200);
        const data = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
          conversations: Array<{ sessionId: string; live: boolean; name: string; updatedAt: number }>;
        };
        assert.equal(data.conversations.length, 1);
        assert.equal(data.conversations[0]?.live, true);
        assert.ok((data.conversations[0]?.updatedAt ?? 0) > 0, "la fecha sale del transcript en disco");
        assert.ok(
          (data.conversations[0]?.name ?? "").length > 0 &&
            data.conversations[0]?.name !== "Conversación anterior",
          "el nombre sale del transcript, no del fallback"
        );
      },
      { sessionsDir }
    );
  } finally {
    rmSync(sessionsDir, { recursive: true, force: true });
  }
});

test("home agent: mode endpoint persists close-on-switch, validates input, and auto-resume skips it", async () => {
  await withServer(async (base, manager) => {
    await fetch(`${base}/home-agent/start`, { method: "POST", headers: AUTH });
    const bad = await fetch(`${base}/home-agent/mode`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "home-session-1", mode: "forever" })
    });
    assert.equal(bad.status, 400);
    const missing = await fetch(`${base}/home-agent/mode`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "nope", mode: "persistent" })
    });
    assert.equal(missing.status, 404);
    const ok = await fetch(`${base}/home-agent/mode`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "home-session-1", mode: "close-on-switch" })
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { sessionId: "home-session-1", mode: "close-on-switch" });
    const status = (await (await fetch(`${base}/home-agent`, { headers: AUTH })).json()) as {
      conversations: Array<{ mode: string }>;
    };
    assert.equal(status.conversations[0]?.mode, "close-on-switch");
    await manager.stop("home-session-1");
  });
});

test("resumePersistentHomeSessions resumes persistent ids only, bounded, skipping live ones", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-home-resume-"));
  try {
    const file = join(dir, "home-agent.json");
    writeFileSync(
      file,
      JSON.stringify({
        sessionId: "a",
        sessionIds: ["a", "b", "c", "d"],
        modes: { a: "persistent", b: "close-on-switch", c: "persistent", d: "persistent" }
      }),
      "utf8"
    );
    const manager = createMockManager();
    const resumed = await resumePersistentHomeSessions(manager, file, 2);
    assert.deepEqual(resumed, ["a", "c"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("home agent: mode endpoint requires auth and rejects bad JSON", async () => {
  await withServer(async (base) => {
    const noAuth = await fetch(`${base}/home-agent/mode`, {
      method: "POST",
      body: JSON.stringify({ sessionId: "x", mode: "persistent" })
    });
    assert.equal(noAuth.status, 401);
    const badJson = await fetch(`${base}/home-agent/mode`, {
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: "{"
    });
    assert.equal(badJson.status, 400);
  });
});
