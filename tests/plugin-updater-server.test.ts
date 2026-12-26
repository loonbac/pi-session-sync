import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createPluginUpdater } from "../src/sync/plugin-updater.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import { createWorkspaceStore } from "../src/sync/workspaces.js";
import type { PluginUpdateItem, PluginUpdateState } from "../src/shared/types.js";
import type { ManagedSessionInfo, SessionManager } from "../src/sync/session-manager.js";

const TOKEN = "test-token-plugins";
const AUTH = { authorization: `Bearer ${TOKEN}` };

function createMockSessionManager(initial: ManagedSessionInfo[] = []): SessionManager & {
  started: Array<{ workspaceId: string; path: string; resumeSessionId?: string }>;
} {
  let live = [...initial];
  const started: Array<{ workspaceId: string; path: string; resumeSessionId?: string }> = [];
  return {
    started,
    async start(input) {
      started.push(input);
      const sessionId = input.resumeSessionId ?? `new-${started.length}`;
      live.push({ sessionId, workspaceId: input.workspaceId, path: input.path, startedAt: Date.now() });
      return { sessionId, workspaceId: input.workspaceId, mode: input.resumeSessionId ? "resume" : "new" };
    },
    async stop(sessionId) {
      live = live.filter((s) => s.sessionId !== sessionId);
    },
    async stopAll() {
      live = [];
    },
    list() {
      return [...live];
    }
  };
}

describe("sync server plugin updater routes & /sessions/start guard", () => {
  it("blocks POST /sessions/start with 409 updating_plugins while an update is in flight, then allows it after reopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-sync-plugins-"));
    try {
      const workspaces = createWorkspaceStore({ file: join(dir, "workspaces.json") });
      const ws = workspaces.add(dir, "demo");
      const registry = createSessionRegistry({ sessionTtlMs: 60_000 });
      const sessionManager = createMockSessionManager([
        { sessionId: "s-live", workspaceId: ws.id, path: ws.path, startedAt: 100 }
      ]);

      let releaseInstall!: () => void;
      const installGate = new Promise<void>((resolve) => {
        releaseInstall = resolve;
      });
      const updates: PluginUpdateItem[] = [
        { name: "gentle-pi", kind: "npm", currentVersion: "5.4.0", latestVersion: "5.5.0" }
      ];

      const pluginUpdater = createPluginUpdater({
        sessionManager,
        onSessionsRetired: (ids) => {
          for (const id of ids) registry.retire(id);
        },
        checkForUpdates: async () => updates,
        installUpdates: async () => {
          await installGate;
        }
      });

      const server = createSyncServer({
        registry,
        token: TOKEN,
        workspaces,
        sessionManager,
        pluginUpdater
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      try {
        // 1. Check detects pending update without killing active session.
        const checkRes = await fetch(`${base}/plugins/check`, { method: "POST", headers: AUTH });
        assert.equal(checkRes.status, 200);
        const checkBody = (await checkRes.json()) as PluginUpdateState;
        assert.equal(checkBody.kind, "available");

        // 2. Trigger update -> 202 accepted, enters updating state.
        const updateRes = await fetch(`${base}/plugins/update`, { method: "POST", headers: AUTH });
        assert.equal(updateRes.status, 202);
        const updateBody = (await updateRes.json()) as PluginUpdateState;
        assert.equal(updateBody.kind, "updating");

        // 3. POST /sessions/start MUST be rejected with 409 updating_plugins.
        const blockedRes = await fetch(`${base}/sessions/start`, {
          method: "POST",
          headers: { ...AUTH, "content-type": "application/json" },
          body: JSON.stringify({ workspaceId: ws.id })
        });
        assert.equal(blockedRes.status, 409);
        const blockedBody = (await blockedRes.json()) as { error: string };
        assert.equal(blockedBody.error, "updating_plugins");

        // 4. Duplicate POST /plugins/update while updating returns 409.
        const dupRes = await fetch(`${base}/plugins/update`, { method: "POST", headers: AUTH });
        assert.equal(dupRes.status, 409);

        // 5. Release install -> session reopens resumed as s-live, state returns to idle.
        releaseInstall();
        for (let i = 0; i < 40 && pluginUpdater.isUpdating(); i += 1) {
          await new Promise((r) => setTimeout(r, 10));
        }

        const statusRes = await fetch(`${base}/plugins/status`, { headers: AUTH });
        assert.equal(statusRes.status, 200);
        const statusBody = (await statusRes.json()) as PluginUpdateState;
        assert.equal(statusBody.kind, "idle");
        assert.deepEqual(sessionManager.started, [
          { workspaceId: ws.id, path: ws.path, resumeSessionId: "s-live" }
        ]);
      } finally {
        pluginUpdater.dispose();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("streams event: plugins over SSE when ?plugins=1 is requested", async () => {
    const registry = createSessionRegistry({ sessionTtlMs: 60_000 });
    const sessionManager = createMockSessionManager([
      { sessionId: "s-1", workspaceId: "ws-1", path: "/tmp/a", startedAt: 1 }
    ]);
    const pluginUpdater = createPluginUpdater({
      sessionManager,
      checkForUpdates: async () => [
        { name: "gentle-engram", kind: "npm", currentVersion: "0.9.0", latestVersion: "0.10.0" }
      ],
      installUpdates: async () => {}
    });

    const server = createSyncServer({ registry, token: TOKEN, sessionManager, pluginUpdater });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const ac = new AbortController();
    try {
      const res = await fetch(`${base}/events?plugins=1`, { headers: AUTH, signal: ac.signal });
      assert.equal(res.status, 200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      // Trigger check so a second event: plugins frame arrives with kind: available.
      const checkPromise = pluginUpdater.checkNow();
      while (!buffer.includes('"kind":"available"')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      await checkPromise;
      assert.match(buffer, /event: plugins\ndata: .*"kind":"idle"/);
      assert.match(buffer, /event: plugins\ndata: .*"kind":"available"/);
      assert.match(buffer, /gentle-engram/);
    } finally {
      ac.abort();
      pluginUpdater.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
