import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

const TOKEN = "device-token-for-tests";

async function withServer(
  run: (context: { base: string }) => Promise<void>
): Promise<void> {
  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const server: Server = createSyncServer({
    registry,
    token: TOKEN,
    subagentCount: () => 2
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    await run({ base });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function session(over: Record<string, unknown> = {}) {
  return {
    app: "pi-session-sync",
    sessionId: "s1",
    name: "pi-custom",
    cwd: "/home/loonbac/Proyectos/pi-custom",
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    activity: "thinking",
    startedAt: 1_700_000_000,
    approvals: [],
    ...over
  };
}

const auth = { Authorization: "Bearer device-token-for-tests" };

test("health answers without a token; everything else requires it", async () => {
  await withServer(async ({ base }) => {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 204);

    const noAuth = await fetch(`${base}/sessions`);
    assert.equal(noAuth.status, 401, "sin token no hay ni lectura: los cwd son sensibles");

    const wrong = await fetch(`${base}/sessions`, { headers: { Authorization: "Bearer nope" } });
    assert.equal(wrong.status, 401);
  });
});

test("a session publishes over the wire and shows up in the aggregate", async () => {
  await withServer(async ({ base }) => {
    const denied = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(session({ sessionId: "a" }))
    });
    assert.equal(denied.status, 401);

    const published = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(session({ sessionId: "a", name: "mdm-gestor" }))
    });
    assert.equal(published.status, 204);

    const aggregate = await (await fetch(`${base}/sessions`, { headers: auth })).json() as {
      sessions: { sessionId: string; name: string; source?: string; reachable?: boolean }[];
      subagents: number;
    };
    assert.equal(aggregate.sessions.length, 1);
    assert.equal(aggregate.sessions[0].name, "mdm-gestor");
    assert.equal(aggregate.sessions[0].source, "published");
    assert.equal(typeof aggregate.sessions[0].reachable, "boolean");
    assert.equal(aggregate.subagents, 2);
  });
});

test("a malformed publish is rejected without touching the registry", async () => {
  await withServer(async ({ base }) => {
    const bad = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ app: "pi-session-sync", sessionId: "" })
    });
    assert.equal(bad.status, 400);

    const aggregate = await (await fetch(`${base}/sessions`, { headers: auth })).json() as {
      sessions: unknown[];
    };
    assert.equal(aggregate.sessions.length, 0);
  });
});

test("a message without a token or a target goes nowhere", async () => {
  await withServer(async ({ base }) => {
    const noAuth = await fetch(`${base}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "s1", message: "hola" })
    });
    assert.equal(noAuth.status, 401);

    const noTarget = await fetch(`${base}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ sessionId: "01a13d56b06974b0a93a325cf20314ba", message: "hola" })
    });
    assert.equal(noTarget.status, 404);

    const noMessage = await fetch(`${base}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ sessionId: "s1", message: "" })
    });
    assert.equal(noMessage.status, 400);
  });
});

test("retiring one session keeps the others; retiring needs the token too", async () => {
  await withServer(async ({ base }) => {
    const headers = { "content-type": "application/json", ...auth };
    await fetch(`${base}/publish`, { method: "POST", headers, body: JSON.stringify(session({ sessionId: "a" })) });
    await fetch(`${base}/publish`, { method: "POST", headers, body: JSON.stringify(session({ sessionId: "b" })) });

    const denied = await fetch(`${base}/retire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "a" })
    });
    assert.equal(denied.status, 401);

    const retired = await fetch(`${base}/retire`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId: "a" })
    });
    assert.equal(retired.status, 204);

    const aggregate = await (await fetch(`${base}/sessions`, { headers: auth })).json() as {
      sessions: { sessionId: string }[];
    };
    assert.deepEqual(aggregate.sessions.map((s) => s.sessionId), ["b"]);
  });
});
