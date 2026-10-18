import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { discoverSessions, createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import type { SessionPublish, SessionSnapshot } from "../src/shared/types.js";

function tempDir(prefix = "pi-discovery-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function samplePublish(over: Partial<SessionPublish> & { sessionId: string }): SessionPublish {
  return {
    app: "pi-session-sync",
    sessionId: over.sessionId,
    name: "test-session",
    cwd: "/home/user/project",
    provider: "test-provider",
    model: "test-model",
    activity: "idle",
    startedAt: Math.floor(Date.now() / 1000),
    approvals: [],
    ...over
  };
}

async function createLiveSocket(dir: string, name = "live.sock"): Promise<{ endpoint: string; close: () => Promise<void> }> {
  const endpoint = join(dir, name);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(endpoint, () => resolve()));
  return {
    endpoint,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

function writePresenceRecord(dir: string, sessionId: string, endpoint: string, createdAt = Date.now()): string {
  const filename = `${sessionId}.hash1234567890.json`;
  const data = {
    version: 1,
    sessionId,
    endpoint,
    createdAt
  };
  writeFileSync(join(dir, filename), JSON.stringify(data));
  return filename;
}

function writeTranscript(
  sessionsDir: string,
  project: string,
  sessionId: string,
  timestampIso: string,
  lines: object[] = []
): string {
  const projDir = join(sessionsDir, project);
  mkdirSync(projDir, { recursive: true });
  const filename = `${timestampIso.replace(/:/g, "-")}_${sessionId}.jsonl`;
  const defaultLines = [
    { type: "session", version: 3, id: sessionId, timestamp: timestampIso, cwd: `/home/user/${project}` },
    { type: "model_change", id: "m1", provider: "anthropic", modelId: "claude-3-7-sonnet" },
    ...lines
  ];
  const fullPath = join(projDir, filename);
  writeFileSync(fullPath, defaultLines.map((l) => JSON.stringify(l)).join("\n"));
  return fullPath;
}

test("discovery: published session gets source: 'published' and reachable: false without a socket", () => {
  const published: SessionSnapshot = {
    ...samplePublish({ sessionId: "pub-1" }),
    lastSeen: 1_700_000_000
  };
  const discovered = discoverSessions([published], {
    presenceDir: tempDir(),
    sessionsDir: tempDir()
  });

  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].sessionId, "pub-1");
  assert.equal(discovered[0].source, "published");
  assert.equal(discovered[0].reachable, false);
});

test("discovery: published session gets reachable: true when a live presence socket exists", async () => {
  const pDir = tempDir();
  const sock = await createLiveSocket(pDir);
  try {
    writePresenceRecord(pDir, "pub-live", sock.endpoint);
    const published: SessionSnapshot = {
      ...samplePublish({ sessionId: "pub-live" }),
      lastSeen: 1_700_000_000
    };
    const discovered = discoverSessions([published], {
      presenceDir: pDir,
      sessionsDir: tempDir()
    });

    assert.equal(discovered.length, 1);
    assert.equal(discovered[0].source, "published");
    assert.equal(discovered[0].reachable, true);
  } finally {
    await sock.close();
    rmSync(pDir, { recursive: true, force: true });
  }
});

test("discovery: attached session with a live socket is discovered with source: 'attached', reachable: true, activity: 'unknown'", async () => {
  const pDir = tempDir();
  const sDir = tempDir();
  const sock = await createLiveSocket(pDir);
  try {
    const createdAt = Date.now() - 5000;
    writePresenceRecord(pDir, "attached-1", sock.endpoint, createdAt);
    writeTranscript(sDir, "my-project", "attached-1", new Date(createdAt).toISOString());

    const discovered = discoverSessions([], {
      presenceDir: pDir,
      sessionsDir: sDir
    });

    assert.equal(discovered.length, 1);
    const item = discovered[0];
    assert.equal(item.sessionId, "attached-1");
    assert.equal(item.source, "attached");
    assert.equal(item.reachable, true);
    assert.equal(item.activity, "unknown");
    assert.equal(item.cwd, "/home/user/my-project");
    assert.equal(item.name, "my-project");
    assert.equal(item.model, "claude-3-7-sonnet");
    assert.equal(item.provider, "anthropic");
  } finally {
    await sock.close();
    rmSync(pDir, { recursive: true, force: true });
    rmSync(sDir, { recursive: true, force: true });
  }
});

test("discovery: stale presence record whose socket does not exist is not discovered", () => {
  const pDir = tempDir();
  try {
    writePresenceRecord(pDir, "stale-1", join(pDir, "nonexistent.sock"));
    const discovered = discoverSessions([], {
      presenceDir: pDir,
      sessionsDir: tempDir()
    });
    assert.equal(discovered.length, 0);
  } finally {
    rmSync(pDir, { recursive: true, force: true });
  }
});

test("discovery: deduplication gives priority: published > attached > transcript", async () => {
  const pDir = tempDir();
  const sDir = tempDir();
  const sock = await createLiveSocket(pDir);
  try {
    const sessionId = "dup-test";
    writePresenceRecord(pDir, sessionId, sock.endpoint);
    writeTranscript(sDir, "proj", sessionId, new Date().toISOString());

    const published: SessionSnapshot = {
      ...samplePublish({ sessionId, name: "published-name", activity: "editing" }),
      lastSeen: Date.now()
    };

    // Published wins over attached and transcript
    const res1 = discoverSessions([published], { presenceDir: pDir, sessionsDir: sDir });
    assert.equal(res1.length, 1);
    assert.equal(res1[0].source, "published");
    assert.equal(res1[0].name, "published-name");
    assert.equal(res1[0].activity, "editing");
    assert.equal(res1[0].reachable, true);

    // Attached wins over transcript when not published
    const res2 = discoverSessions([], { presenceDir: pDir, sessionsDir: sDir });
    assert.equal(res2.length, 1);
    assert.equal(res2[0].source, "attached");
    assert.equal(res2[0].activity, "unknown");
    assert.equal(res2[0].reachable, true);
  } finally {
    await sock.close();
    rmSync(pDir, { recursive: true, force: true });
    rmSync(sDir, { recursive: true, force: true });
  }
});

test("discovery: recent transcript within window is discovered with source: 'transcript', reachable: false, activity: 'unknown'", () => {
  const sDir = tempDir();
  try {
    const now = Date.now();
    writeTranscript(sDir, "tool-project", "trans-1", new Date(now - 10_000).toISOString());

    const discovered = discoverSessions([], {
      presenceDir: tempDir(),
      sessionsDir: sDir,
      discoveryWindowMs: 30 * 60 * 1000,
      now: () => now
    });

    assert.equal(discovered.length, 1);
    const item = discovered[0];
    assert.equal(item.sessionId, "trans-1");
    assert.equal(item.source, "transcript");
    assert.equal(item.reachable, false);
    assert.equal(item.activity, "unknown");
    assert.equal(item.cwd, "/home/user/tool-project");
    assert.equal(item.name, "tool-project");
  } finally {
    rmSync(sDir, { recursive: true, force: true });
  }
});

test("discovery: transcript older than discoveryWindowMs is ignored", () => {
  const sDir = tempDir();
  try {
    const now = Date.now();
    const filePath = writeTranscript(sDir, "old-proj", "old-trans", new Date(now - 40 * 60 * 1000).toISOString());

    // Artificial old mtime: 35 minutes ago
    const oldMtime = new Date(now - 35 * 60 * 1000);
    utimesSync(filePath, oldMtime, oldMtime);

    const discovered = discoverSessions([], {
      presenceDir: tempDir(),
      sessionsDir: sDir,
      discoveryWindowMs: 30 * 60 * 1000,
      now: () => now
    });

    assert.equal(discovered.length, 0);
  } finally {
    rmSync(sDir, { recursive: true, force: true });
  }
});

test("discovery: does not mutate the published sessions input or registry state", () => {
  const registry = createSessionRegistry();
  registry.publish(samplePublish({ sessionId: "orig-1" }));
  const initial = registry.aggregate().sessions;

  const discovered = discoverSessions(initial, {
    presenceDir: tempDir(),
    sessionsDir: tempDir()
  });

  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].source, "published");
  // Original published session in registry should remain untouched
  const after = registry.aggregate().sessions;
  assert.equal(after[0].source, undefined);
  assert.equal(after[0].reachable, undefined);
});

test("discovery: missing directory or broken JSON is skipped silently without throwing", () => {
  const pDir = tempDir();
  const sDir = tempDir();
  try {
    writeFileSync(join(pDir, "broken-session.hash.json"), "NOT_JSON");
    mkdirSync(join(sDir, "broken-project"), { recursive: true });
    writeFileSync(join(sDir, "broken-project", "2026-10-18_corrupt.jsonl"), "INVALID JSON");

    assert.doesNotThrow(() => {
      const discovered = discoverSessions([], {
        presenceDir: pDir,
        sessionsDir: sDir
      });
      assert.equal(discovered.length, 0);
    });
  } finally {
    rmSync(pDir, { recursive: true, force: true });
    rmSync(sDir, { recursive: true, force: true });
  }
});

test("sync server /sessions returns discovered attached and transcript sessions", async () => {
  const pDir = tempDir();
  const sDir = tempDir();
  const sock = await createLiveSocket(pDir);
  try {
    writePresenceRecord(pDir, "att-server", sock.endpoint);
    writeTranscript(sDir, "proj-server", "trans-server", new Date().toISOString());

    const registry = createSessionRegistry();
    registry.publish(samplePublish({ sessionId: "pub-server" }));

    const server = createSyncServer({
      registry,
      token: "test-token",
      presenceDir: pDir,
      sessionsDir: sDir
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/sessions`, {
        headers: { Authorization: "Bearer test-token" }
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as { sessions: SessionSnapshot[] };
      assert.equal(data.sessions.length, 3);
      const byId = new Map(data.sessions.map((s) => [s.sessionId, s]));

      const pub = byId.get("pub-server")!;
      assert.equal(pub.source, "published");
      assert.equal(pub.reachable, false);

      const att = byId.get("att-server")!;
      assert.equal(att.source, "attached");
      assert.equal(att.reachable, true);
      assert.equal(att.activity, "unknown");

      const tra = byId.get("trans-server")!;
      assert.equal(tra.source, "transcript");
      assert.equal(tra.reachable, false);
      assert.equal(tra.activity, "unknown");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await sock.close();
    rmSync(pDir, { recursive: true, force: true });
    rmSync(sDir, { recursive: true, force: true });
  }
});
