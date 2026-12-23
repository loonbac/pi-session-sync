import test from "node:test";
import assert from "node:assert/strict";
import { createSyncDaemon } from "../src/helper/index.js";
import { resolveSyncConfig } from "../src/shared/config.js";

function env(over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const base = { ...process.env, PI_SYNC_PORT: "0" };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) delete base[key];
    else base[key] = value;
  }
  return base as NodeJS.ProcessEnv;
}

test("the daemon refuses to serve without a device token", async () => {
  const config = resolveSyncConfig(env({ PI_SYNC_TOKEN: undefined }));
  assert.equal(config.hasToken, false);
  await assert.rejects(() => createSyncDaemon({ config }).start(), /token/i);
});

test("with a token the daemon serves health and the session aggregate", async () => {
  const config = resolveSyncConfig(env({ PI_SYNC_TOKEN: "secreto" }));
  const daemon = createSyncDaemon({ config });
  const { base, close } = await daemon.start();
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 204);

    const denied = await fetch(`${base}/sessions`);
    assert.equal(denied.status, 401);

    const published = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: "Bearer secreto" },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId: "s1",
        name: "pi-custom",
        cwd: "/home/loonbac/Proyectos/pi-custom",
        provider: "opencode-go",
        model: "deepseek-v4.1-flash",
        activity: "thinking",
        startedAt: 1_700_000_000,
        approvals: []
      })
    });
    assert.equal(published.status, 204);

    const aggregate = await (
      await fetch(`${base}/sessions`, { headers: { Authorization: "Bearer secreto" } })
    ).json() as { sessions: { sessionId: string }[]; subagents: number };
    assert.equal(aggregate.sessions.length, 1);
    assert.equal(aggregate.sessions[0].sessionId, "s1");
  } finally {
    await close();
  }
});

test("the daemon serves the packaged shell from the same origin", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-shell-"));
  try {
    writeFileSync(join(dir, "index.html"), "<h1>pi</h1>");
    const config = resolveSyncConfig(env({ PI_SYNC_TOKEN: "secreto" }));
    const daemon = createSyncDaemon({ config, pwaDir: dir });
    const { base, close } = await daemon.start();
    try {
      const shell = await fetch(`${base}/`);
      assert.equal(shell.status, 200);
      assert.match(await shell.text(), /<h1>pi<\/h1>/);
    } finally {
      await close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stopped daemon answers nothing and a second stop is safe", async () => {
  const config = resolveSyncConfig(env({ PI_SYNC_TOKEN: "secreto" }));
  const daemon = createSyncDaemon({ config });
  const { base, close } = await daemon.start();
  await close();
  await close();
  await assert.rejects(fetch(`${base}/health`), /fetch failed|ECONNREFUSED|socket/i);
});

test("closing the daemon resolves while an SSE client is still connected", async () => {
  const config = resolveSyncConfig(env({ PI_SYNC_TOKEN: "secreto" }));
  const daemon = createSyncDaemon({ config });
  const { base, close } = await daemon.start();
  const controller = new AbortController();
  const stream = await fetch(`${base}/events`, {
    headers: { Authorization: "Bearer secreto" },
    signal: controller.signal
  });
  assert.equal(stream.status, 200);
  const reader = stream.body?.getReader();
  void reader?.read().catch(() => {});
  try {
    await Promise.race([
      close(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("close hung with an SSE client")), 2000)
      )
    ]);
  } finally {
    controller.abort();
  }
});
