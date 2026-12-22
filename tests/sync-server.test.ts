import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
    subagentCount: () => 2,
    listSubagents: (opts) => {
      const sample = [
        { id: "sub-1", agent: "gentle-ai-explore", label: "map", status: "running" as const, parentSessionId: "s1" },
        { id: "sub-2", agent: "gentle-ai-worker", label: "edit", status: "completed" as const, parentSessionId: "s2" }
      ];
      const filtered = opts?.parentSessionId
        ? sample.filter((item) => item.parentSessionId === opts.parentSessionId)
        : sample;
      const scoped = opts?.activeOnly
        ? filtered.filter((item) => item.status === "running")
        : filtered;
      return opts?.limit ? scoped.slice(0, opts.limit) : scoped;
    }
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

test("/abort requires bearer token like /send", async () => {
  await withServer(async ({ base }) => {
    const noAuth = await fetch(`${base}/abort`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "s1" })
    });
    assert.equal(noAuth.status, 401);
  });
});

test("/abort returns 404 when session is unknown or not published", async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/abort`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ sessionId: "non-existent-session" })
    });
    assert.equal(res.status, 404);
    const body = await res.json() as { error?: string };
    assert.equal(body.error, "not_found");
  });
});

test("/abort returns 503 when session has no published control endpoint", async () => {
  await withServer(async ({ base }) => {
    const headers = { "content-type": "application/json", ...auth };
    await fetch(`${base}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify(session({ sessionId: "old-session-without-control" }))
    });

    const res = await fetch(`${base}/abort`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId: "old-session-without-control" })
    });
    assert.equal(res.status, 503);
    const body = await res.json() as { error?: string };
    assert.equal(body.error, "no-control-channel");
  });
});

test("/abort returns 200 when session accepts abort over control socket", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-abort-"));
  const sockPath = path.join(dir, "control.sock");
  let abortReceived = false;

  const mockControlServer = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        const frame = JSON.parse(buffer.split("\n")[0]);
        if (frame.command === "abort") {
          abortReceived = true;
          socket.write(`${JSON.stringify({ version: 1, kind: "control-result", id: frame.id, ok: true })}\n`);
        }
      }
    });
  });

  await new Promise<void>((resolve) => mockControlServer.listen(sockPath, resolve));

  try {
    await withServer(async ({ base }) => {
      const headers = { "content-type": "application/json", ...auth };
      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({
          sessionId: "live-abort-session",
          control: { endpoint: sockPath }
        }))
      });

      const res = await fetch(`${base}/abort`, {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionId: "live-abort-session" })
      });
      assert.equal(res.status, 200);
      const body = await res.json() as { ok?: boolean };
      assert.equal(body.ok, true);
      assert.equal(abortReceived, true);
    });
  } finally {
    mockControlServer.close();
    try {
      if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath);
      if (fs.existsSync(dir)) fs.rmdirSync(dir);
    } catch {}
  }
});

test("un socket de control fuera del TMPDIR del daemon igual vale", async () => {
  // El daemon hereda el TMPDIR del shell que lo lanzó; la sesión de Pi no
  // tiene TMPDIR. Validar por prefijo de tmpdir() ataba el canal al entorno de
  // cada proceso y descartaba endpoints legítimos: la propiedad es del archivo.
  const outside = os.tmpdir() === "/tmp" ? "/var/tmp" : "/tmp";
  const dir = fs.mkdtempSync(path.join(outside, "pi-sync-outside-"));
  const sockPath = path.join(dir, "control.sock");
  const mock = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\n")) return;
      const frame = JSON.parse(buffer.split("\n")[0]);
      socket.write(`${JSON.stringify({ version: 1, kind: "control-result", id: frame.id, ok: true })}\n`);
    });
  });
  await new Promise<void>((resolve) => mock.listen(sockPath, resolve));

  try {
    await withServer(async ({ base }) => {
      const headers = { "content-type": "application/json", ...auth };
      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({ sessionId: "outside-tmpdir", control: { endpoint: sockPath } }))
      });
      const res = await fetch(`${base}/abort`, {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionId: "outside-tmpdir" })
      });
      assert.equal(res.status, 200, "el canal funciona aunque el TMPDIR no coincida");
    });
  } finally {
    mock.close();
    try {
      if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath);
      fs.rmdirSync(dir);
    } catch {}
  }
});

test("un archivo común no es un canal de control", async () => {
  const dir = path.join(os.tmpdir(), "pi-sync-control-fake");
  fs.mkdirSync(dir, { recursive: true });
  const fake = path.join(dir, "not-a-socket.sock");
  fs.writeFileSync(fake, "");
  try {
    await withServer(async ({ base }) => {
      const headers = { "content-type": "application/json", ...auth };
      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({ sessionId: "fake-channel", control: { endpoint: fake } }))
      });
      const res = await fetch(`${base}/abort`, {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionId: "fake-channel" })
      });
      assert.equal(res.status, 503, "un path que no es socket no se acepta como canal");
    });
  } finally {
    try {
      fs.unlinkSync(fake);
      fs.rmdirSync(dir);
    } catch {}
  }
});

test("PRESERVE: /send behaves exactly as before", async () => {
  await withServer(async ({ base }) => {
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

test("GET /subagents requires auth and forwards limit/sessionId filters", async () => {
  await withServer(async ({ base }) => {
    const denied = await fetch(`${base}/subagents`);
    assert.equal(denied.status, 401);

    const all = (await (await fetch(`${base}/subagents`, { headers: auth })).json()) as {
      subagents: Array<{ id: string }>;
    };
    assert.deepEqual(all.subagents.map((item) => item.id), ["sub-1", "sub-2"]);

    const filtered = (await (await fetch(`${base}/subagents?sessionId=s1`, { headers: auth })).json()) as {
      subagents: Array<{ id: string }>;
    };
    assert.deepEqual(filtered.subagents.map((item) => item.id), ["sub-1"]);

    const limited = (await (await fetch(`${base}/subagents?limit=1`, { headers: auth })).json()) as {
      subagents: Array<{ id: string }>;
    };
    assert.deepEqual(limited.subagents.map((item) => item.id), ["sub-1"]);

    const active = (await (await fetch(`${base}/subagents?active=true`, { headers: auth })).json()) as {
      subagents: Array<{ id: string }>;
    };
    assert.deepEqual(active.subagents.map((item) => item.id), ["sub-1"]);
  });
});
