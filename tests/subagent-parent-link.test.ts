import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import type { SessionAggregate, SessionPublish } from "../src/shared/types.js";

const TOKEN = "test-token-subagent-link";
const AUTH = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

function publishPayload(overrides: Partial<SessionPublish>): SessionPublish {
  return {
    app: "pi-session-sync",
    sessionId: "sess-1",
    name: "Hyperemia",
    cwd: "/home/loonbac/Proyectos/Hyperemia",
    provider: "opencode-go",
    model: "muse-ember-1.1",
    activity: "idle",
    startedAt: 1_700_000_000,
    approvals: [],
    ...overrides
  };
}

describe("subagent parent correlation in /sessions", () => {
  it("preserves isSubagent and correlates child sessions to their live parent in the same cwd", async () => {
    const registry = createSessionRegistry({ sessionTtlMs: 60_000 });
    const server = createSyncServer({
      registry,
      token: TOKEN,
      listSubagents: () => [
        {
          id: "task-1",
          agent: "gentle-ai-worker",
          label: "Fix layout",
          status: "running",
          parentSessionId: "parent-1"
        }
      ]
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      await fetch(`${base}/publish`, {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify(publishPayload({ sessionId: "parent-1", name: "Hyperemia wallpaper" }))
      });
      await fetch(`${base}/publish`, {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify(
          publishPayload({
            sessionId: "child-1",
            name: "Hyperemia",
            activity: "tooling",
            isSubagent: true
          })
        )
      });

      const res = await fetch(`${base}/sessions`, { headers: { authorization: `Bearer ${TOKEN}` } });
      assert.equal(res.status, 200);
      const body = (await res.json()) as SessionAggregate;
      const parent = body.sessions.find((s) => s.sessionId === "parent-1");
      const child = body.sessions.find((s) => s.sessionId === "child-1");
      assert.ok(parent);
      assert.ok(child);
      assert.equal(parent.isSubagent, undefined);
      assert.equal(child.isSubagent, true);
      assert.equal(child.parentSessionId, "parent-1");
      assert.equal(child.managed, false);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
