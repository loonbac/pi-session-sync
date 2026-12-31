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
    // S1: sin detección ya no se calcula `reachable` (era un dato del
    // descubrimiento); la sesión publicada se considera alcanzable.
    assert.equal(aggregate.sessions[0].reachable, undefined);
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

/* ---------------------------------------------------------------------------
 * S2-S4 de odd/tasks/pi-session-manager.md: explorador de carpetas,
 * workspaces gestionados y arranque/parada de sesiones Pi.
 * ------------------------------------------------------------------------- */

import { createWorkspaceStore } from "../src/sync/workspaces.js";
import { createSessionManager } from "../src/sync/session-manager.js";
import { setTimeout as delay } from "node:timers/promises";

interface FullHarness {
  base: string;
  scratch: string;
  workspace: string;
  sessionsDir: string;
  presenceDir: string;
}

/**
 * Server with the session-manager wiring: a private scratch fsRoot, a
 * workspace directory (git), a fake `pi` binary that stays alive and records
 * its invocations, and transcript/presence scratch directories.
 */
async function withFullServer(
  run: (context: FullHarness & { store: ReturnType<typeof createWorkspaceStore> }) => Promise<void>,
  options: { killTimeoutMs?: number } = {}
): Promise<void> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-ws-"));
  const sessionsDir = path.join(scratch, "sessions");
  const presenceDir = path.join(scratch, "presence");
  const workspace = path.join(scratch, "workspace");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(presenceDir, { recursive: true });
  fs.mkdirSync(path.join(workspace, ".git"), { recursive: true });

  const piBin = path.join(scratch, "fake-pi.mjs");
  fs.writeFileSync(
    piBin,
    `#!/usr/bin/env node
process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1000);
`
  );
  fs.chmodSync(piBin, 0o755);

  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const store = createWorkspaceStore({ file: path.join(scratch, "state", "workspaces.json") });
  const manager = createSessionManager({
    piBin,
    baseEnv: process.env,
    ...(options.killTimeoutMs === undefined ? {} : { killTimeoutMs: options.killTimeoutMs })
  });
  const server: Server = createSyncServer({
    registry,
    token: TOKEN,
    fsRoot: scratch,
    workspaces: store,
    sessionManager: manager,
    sessionsDir,
    presenceDir
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const port = (server.address() as AddressInfo).port;
  try {
    await run({ base: `http://127.0.0.1:${port}`, scratch, workspace, sessionsDir, presenceDir, store });
  } finally {
    await manager.stopAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

test("the new session-manager routes demand the token like every other API route", async () => {
  await withFullServer(async ({ base }) => {
    for (const [path, init] of [
      ["/folders", undefined],
      ["/workspaces", undefined],
      ["/sessions/start", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }],
      ["/sessions/stop", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }]
    ] as const) {
      const res = await fetch(`${base}${path}`, init);
      assert.equal(res.status, 401, `${path} sin token no se sirve`);
    }
  });
});

test("GET /folders lists the daemon filesystem with git markers and clamps the parent", async () => {
  await withFullServer(async ({ base, scratch, workspace }) => {
    fs.mkdirSync(path.join(scratch, "plain-dir"));
    fs.writeFileSync(path.join(scratch, "file.txt"), "no es directorio");

    const root = (await (await fetch(`${base}/folders`, { headers: auth })).json()) as {
      path: string;
      parent: string | null;
      entries: Array<{ name: string; path: string; isGit: boolean }>;
    };
    assert.equal(root.path, scratch);
    assert.equal(root.parent, null);
    const names = root.entries.map((e) => e.name);
    assert.ok(names.includes("workspace"));
    assert.ok(!names.some((n) => n.startsWith(".")), "ocultos fuera");

    const inside = (await (await fetch(`${base}/folders?path=${encodeURIComponent(workspace)}`, { headers: auth })).json()) as {
      parent: string | null;
      entries: unknown[];
    };
    assert.equal(inside.parent, scratch);
    assert.deepEqual(inside.entries, [], "el workspace vacío no lista nada");

    const escape = await fetch(`${base}/folders?path=${encodeURIComponent(path.join(scratch, ".."))}`, { headers: auth });
    assert.equal(escape.status, 403, "salir de la raíz es 403");

    const file = await fetch(`${base}/folders?path=${encodeURIComponent(path.join(scratch, "file.txt"))}`, { headers: auth });
    assert.equal(file.status, 400, "un archivo no es un directorio");
  });
});

test("workspaces CRUD: 201 new, 200 existing, 400 not-git, 204 delete, 404 unknown", async () => {
  await withFullServer(async ({ base, scratch, workspace }) => {
    const headers = { "content-type": "application/json", ...auth };

    const notGit = await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: path.join(scratch, "plain") }) });
    assert.equal(notGit.status, 400, "una carpeta sin .git no es un workspace");

    const created = await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) });
    assert.equal(created.status, 201);
    const ws = (await created.json()) as { workspace: { id: string; name: string; path: string } };
    assert.equal(ws.workspace.path, workspace);
    assert.equal(ws.workspace.name, "workspace");

    const again = await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) });
    assert.equal(again.status, 200, "la misma ruta devuelve el workspace existente");
    assert.equal(((await again.json()) as { workspace: { id: string } }).workspace.id, ws.workspace.id);

    const list = (await (await fetch(`${base}/workspaces`, { headers: auth })).json()) as { workspaces: unknown[] };
    assert.equal(list.workspaces.length, 1);

    const deleted = await fetch(`${base}/workspaces/${ws.workspace.id}`, { method: "DELETE", headers: auth });
    assert.equal(deleted.status, 204);
    const deletedAgain = await fetch(`${base}/workspaces/${ws.workspace.id}`, { method: "DELETE", headers: auth });
    assert.equal(deletedAgain.status, 404);
  });
});

test("sessions/start + sessions/stop: lifecycle with the fake pi, including conflict and validation", async () => {
  await withFullServer(async ({ base, workspace }) => {
    const headers = { "content-type": "application/json", ...auth };
    const ws = ((await (await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) })).json()) as { workspace: { id: string } }).workspace;

    const missing = await fetch(`${base}/sessions/start`, { method: "POST", headers, body: JSON.stringify({}) });
    assert.equal(missing.status, 400, "falta workspaceId");

    const unknown = await fetch(`${base}/sessions/start`, { method: "POST", headers, body: JSON.stringify({ workspaceId: "no-existe" }) });
    assert.equal(unknown.status, 404, "workspace desconocido");

    const started = await fetch(`${base}/sessions/start`, { method: "POST", headers, body: JSON.stringify({ workspaceId: ws.id }) });
    assert.equal(started.status, 200);
    const startedBody = (await started.json()) as { sessionId: string; workspaceId: string; mode: string };
    assert.equal(startedBody.workspaceId, ws.id);
    assert.equal(startedBody.mode, "new");

    const second = await fetch(`${base}/sessions/start`, { method: "POST", headers, body: JSON.stringify({ workspaceId: ws.id }) });
    assert.equal(second.status, 200, "un segundo arranque vivo en el mismo workspace está permitido");
    const secondBody = (await second.json()) as { sessionId: string; workspaceId: string; mode: string };
    assert.equal(secondBody.workspaceId, ws.id);
    assert.notEqual(secondBody.sessionId, startedBody.sessionId);

    const resumed = await fetch(`${base}/sessions/start`, { method: "POST", headers, body: JSON.stringify({ workspaceId: ws.id, resumeSessionId: startedBody.sessionId }) });
    assert.equal(resumed.status, 409, "reanudar la misma sesión mientras ya está viva sigue siendo conflicto");

    const stopped = await fetch(`${base}/sessions/stop`, { method: "POST", headers, body: JSON.stringify({ sessionId: startedBody.sessionId }) });
    assert.equal(stopped.status, 204);
    const stoppedSecond = await fetch(`${base}/sessions/stop`, { method: "POST", headers, body: JSON.stringify({ sessionId: secondBody.sessionId }) });
    assert.equal(stoppedSecond.status, 204);

    await delay(700); // el hijo muere por SIGTERM (plazo 300ms); el workspace queda libre
    const restart = await fetch(`${base}/sessions/start`, { method: "POST", headers, body: JSON.stringify({ workspaceId: ws.id, resumeSessionId: "old-session" }) });
    assert.equal(restart.status, 200);
    const restarted = (await restart.json()) as { sessionId: string; mode: string };
    assert.equal(restarted.mode, "resume");

    const stopUnknown = await fetch(`${base}/sessions/stop`, { method: "POST", headers, body: JSON.stringify({ sessionId: "fantasma" }) });
    assert.equal(stopUnknown.status, 404);

    await fetch(`${base}/sessions/stop`, { method: "POST", headers, body: JSON.stringify({ sessionId: restarted.sessionId }) });

    // Con el workspace libre otra vez, borrarlo vuelve a funcionar.
    const deleted = await fetch(`${base}/workspaces/${ws.id}`, { method: "DELETE", headers: auth });
    assert.equal(deleted.status, 204);
  }, { killTimeoutMs: 300 });
});

test("DELETE /workspaces/:id refuses while a managed session is live there", async () => {
  await withFullServer(async ({ base, workspace }) => {
    const headers = { "content-type": "application/json", ...auth };
    const ws = ((await (await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) })).json()) as { workspace: { id: string } }).workspace;
    const started = (await (await fetch(`${base}/sessions/start`, { method: "POST", headers, body: JSON.stringify({ workspaceId: ws.id }) })).json()) as { sessionId: string };

    const busy = await fetch(`${base}/workspaces/${ws.id}`, { method: "DELETE", headers: auth });
    assert.equal(busy.status, 400, "no se borra un workspace con sesión gestionada viva");

    await fetch(`${base}/sessions/stop`, { method: "POST", headers, body: JSON.stringify({ sessionId: started.sessionId }) });
  }, { killTimeoutMs: 300 });
});

function writeWorkspaceTranscript(sessionsDir: string, project: string, sessionId: string, timestampIso: string, cwd: string, userText: string): void {
  const projDir = path.join(sessionsDir, project);
  fs.mkdirSync(projDir, { recursive: true });
  const lines = [
    { type: "session", version: 3, id: sessionId, timestamp: timestampIso, cwd },
    { type: "message", id: "u1", timestamp: timestampIso, message: { role: "user", content: [{ type: "text", text: userText }] } }
  ];
  fs.writeFileSync(path.join(projDir, `${timestampIso.replace(/:/g, "-")}_${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
}

test("GET /workspaces/:id/sessions lists resumable transcripts of that workspace, newest first", async () => {
  await withFullServer(async ({ base, workspace, sessionsDir }) => {
    const headers = { "content-type": "application/json", ...auth };
    const ws = ((await (await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) })).json()) as { workspace: { id: string } }).workspace;

    writeWorkspaceTranscript(sessionsDir, "proj-a", "older-1", "2026-01-01T10:00:00.000Z", workspace, "arreglo del login");
    writeWorkspaceTranscript(sessionsDir, "proj-a", "newer-2", "2026-01-02T10:00:00.000Z", workspace, "migra la tabla a audit");
    writeWorkspaceTranscript(sessionsDir, "proj-b", "elsewhere-3", "2026-01-03T10:00:00.000Z", "/otra/carpeta", "no es de este workspace");
    // named-3: session_info explícito manda sobre la derivación, y el preview limpia el prefijo peer.
    fs.mkdirSync(path.join(sessionsDir, "proj-a"), { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, "proj-a", "2026-01-04T10-00-00-000Z_named-3.jsonl"),
      [
        { type: "session", version: 3, id: "named-3", timestamp: "2026-01-04T10:00:00.000Z", cwd: workspace },
        { type: "session_info", id: "info-1", timestamp: "2026-01-04T10:00:30.000Z", name: "Blood vigilante" },
        {
          type: "message",
          id: "u1",
          timestamp: "2026-01-04T10:00:05.000Z",
          message: {
            role: "user",
            content: [{ type: "text", text: "[Peer message from watcher on Korosoft (session: abc)]\nquiero revisar el watcher de blood" }]
          }
        }
      ]
        .map((l) => JSON.stringify(l))
        .join("\n")
    );

    const res = await fetch(`${base}/workspaces/${ws.id}/sessions`, { headers: auth });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { sessions: Array<{ sessionId: string; name: string; updatedAt: number; preview: string }> };
    assert.deepEqual(body.sessions.map((s) => s.sessionId), ["named-3", "newer-2", "older-1"], "más recientes primero");
    assert.equal(body.sessions[0].name, "Blood vigilante", "session_info manda sobre el nombre derivado");
    assert.equal(body.sessions[0].preview, "quiero revisar el watcher de blood", "el preview limpia el prefijo peer");
    assert.equal(body.sessions[1].preview, "migra la tabla a audit");
    assert.equal(body.sessions[1].name, "Tabla a audit", "el nombre deriva del primer mensaje sustantivo, como el título en vivo");
    assert.equal(typeof body.sessions[0].updatedAt, "number");

    const unknown = await fetch(`${base}/workspaces/no-existe/sessions`, { headers: auth });
    assert.equal(unknown.status, 404);
  });
});

test("POST /workspaces/reorder persists the drag order and rejects unknown ids", async () => {
  await withFullServer(async ({ base, workspace }) => {
    const headers = { "content-type": "application/json", ...auth };
    const secondDir = path.join(path.dirname(workspace), "workspace-2");
    fs.mkdirSync(path.join(secondDir, ".git"), { recursive: true });
    const first = ((await (await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) })).json()) as { workspace: { id: string } }).workspace;
    const second = ((await (await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: secondDir }) })).json()) as { workspace: { id: string } }).workspace;

    const bad = await fetch(`${base}/workspaces/reorder`, { method: "POST", headers, body: JSON.stringify({ ids: ["no-existe"] }) });
    assert.equal(bad.status, 400, "ids desconocidos se rechazan");

    const ok = await fetch(`${base}/workspaces/reorder`, { method: "POST", headers, body: JSON.stringify({ ids: [second.id, first.id] }) });
    assert.equal(ok.status, 200);
    const listed = ((await (await fetch(`${base}/workspaces`, { headers: auth })).json()) as { workspaces: Array<{ id: string }> }).workspaces;
    assert.deepEqual(listed.map((w) => w.id), [second.id, first.id], "el orden arrastrado queda como orden de listado");
  });
});

test("POST /send falls back to the control endpoint when there is no presence record", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-send-fallback-"));
  const sockPath = path.join(dir, "control.sock");
  const received: Array<{ command?: string; text?: string }> = [];
  const mockControl = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\n")) return;
      const frame = JSON.parse(buffer.split("\n")[0]) as { id?: string; command?: string; text?: string };
      received.push(frame);
      // The session refuses what it does not want: that answer must surface.
      const ok = frame.text !== "rechaza-esto";
      socket.write(`${JSON.stringify({ version: 1, kind: "control-result", id: frame.id, ok })}\n`);
    });
  });
  await new Promise<void>((resolve) => mockControl.listen(sockPath, resolve));

  try {
    await withFullServer(async ({ base }) => {
      const headers = { "content-type": "application/json", ...auth };
      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({ sessionId: "with-control", control: { endpoint: sockPath } }))
      });

      const ok = await fetch(`${base}/send`, { method: "POST", headers, body: JSON.stringify({ sessionId: "with-control", message: "hola desde el daemon" }) });
      assert.equal(ok.status, 200, "sin registro de presencia, el texto viaja por el socket de control");
      assert.equal(received[0]?.command, "send");
      assert.equal(received[0]?.text, "hola desde el daemon");

      received.length = 0;
      const rejected = await fetch(`${base}/send`, { method: "POST", headers, body: JSON.stringify({ sessionId: "with-control", message: "rechaza-esto" }) });
      assert.equal(rejected.status, 502, "un rechazo del canal de control se mapea como el resto de las rutas");
      assert.equal(received[0]?.command, "send");
    });
  } finally {
    mockControl.close();
    try {
      fs.unlinkSync(sockPath);
      fs.rmdirSync(dir);
    } catch {}
  }
});

test("POST /sessions/start rejects resuming a session that is already open in the web", async () => {
  await withFullServer(async ({ base, workspace }) => {
    const headers = { "content-type": "application/json", ...auth };
    const ws = ((await (await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) })).json()) as { workspace: { id: string } }).workspace;

    // Publish a live session in the registry (no managed child running in sessionManager).
    const openId = "already-open-session";
    const pub = await fetch(`${base}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify(session({ sessionId: openId, cwd: workspace }))
    });
    assert.equal(pub.status, 204);

    const dup = await fetch(`${base}/sessions/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({ workspaceId: ws.id, resumeSessionId: openId })
    });
    assert.equal(dup.status, 409, "no debe dejar retomar una sesión que ya está abierta en la web");
    const body = (await dup.json()) as { error?: string };
    assert.equal(body.error, "already_open");
  });
});

test("CLI/SSH sessions are marked managed:false, cannot be stopped or have their workspace deleted until retired and taken over by the web", async () => {
  await withFullServer(async ({ base, workspace }) => {
    const headers = { "content-type": "application/json", ...auth };
    const ws = ((await (await fetch(`${base}/workspaces`, { method: "POST", headers, body: JSON.stringify({ path: workspace }) })).json()) as { workspace: { id: string } }).workspace;

    // 1. CLI/SSH session publishes directly to the daemon without SessionManager.
    const cliId = "cli-ssh-session";
    const pub = await fetch(`${base}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify(session({ sessionId: cliId, cwd: workspace }))
    });
    assert.equal(pub.status, 204);

    const list1 = (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as {
      sessions: Array<{ sessionId: string; managed?: boolean }>;
    };
    assert.equal(list1.sessions.find((s) => s.sessionId === cliId)?.managed, false, "sesión CLI/SSH se reporta con managed: false");

    // 2. Web cannot stop the CLI/SSH session.
    const stopCli = await fetch(`${base}/sessions/stop`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId: cliId })
    });
    assert.equal(stopCli.status, 403, "no se puede cerrar desde la web una sesión abierta por CLI/SSH");
    assert.equal(((await stopCli.json()) as { error?: string }).error, "not_managed");

    // 3. Web cannot delete the workspace while the CLI/SSH session is live there.
    const delWhileCli = await fetch(`${base}/workspaces/${ws.id}`, { method: "DELETE", headers: auth });
    assert.equal(delWhileCli.status, 400, "no se puede borrar el workspace con una sesión CLI/SSH viva");
    assert.equal(((await delWhileCli.json()) as { error?: string }).error, "session_live");

    // 4. User exits the CLI/SSH session -> retires from registry.
    const ret = await fetch(`${base}/retire`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId: cliId })
    });
    assert.equal(ret.status, 204);

    // 5. Now the web resumes that same session -> managed: true and closable from the web.
    const resumed = await fetch(`${base}/sessions/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({ workspaceId: ws.id, resumeSessionId: cliId })
    });
    assert.equal(resumed.status, 200);

    // Simulate the web-spawned child publishing its snapshot.
    await fetch(`${base}/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify(session({ sessionId: cliId, cwd: workspace }))
    });
    const list2 = (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as {
      sessions: Array<{ sessionId: string; managed?: boolean }>;
    };
    assert.equal(list2.sessions.find((s) => s.sessionId === cliId)?.managed, true, "al retomarla la web pasa a managed: true");

    // 6. Now POST /sessions/stop succeeds and immediately removes it from /sessions.
    const stopWeb = await fetch(`${base}/sessions/stop`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId: cliId })
    });
    assert.equal(stopWeb.status, 204, "una sesión controlada por la web sí se puede cerrar");

    const list3 = (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as {
      sessions: Array<{ sessionId: string }>;
    };
    assert.equal(list3.sessions.some((s) => s.sessionId === cliId), false, "al cerrarla desaparece de /sessions al instante");

    // 7. Workspace can now be deleted cleanly.
    const delAfter = await fetch(`${base}/workspaces/${ws.id}`, { method: "DELETE", headers: auth });
    assert.equal(delAfter.status, 204);
  }, { killTimeoutMs: 300 });
});
