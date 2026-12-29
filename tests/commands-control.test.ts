import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { collectSessionCommands } from "../src/extension/state.js";
import { startControlServer } from "../src/extension/control-server.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import extension from "../src/extension/index.js";

// T5 de odd/tasks/pi-control-surface.md (R5): el menú «/» solo ofrece lo
// alcanzable de verdad. Acciones directas por el canal de control (/stop =
// abort de T1, /model de T3, /compact y /reload verificados contra la API
// de Pi) y, aparte, los comandos que la propia sesión publica vía
// getCommands() —esos se insertan como texto en el borrador, no se finge
// que el daemon los ejecuta—.

test("collectSessionCommands: publica name/description/source sin duplicados; sin getCommands no hay lista", () => {
  const commands = collectSessionCommands({
    getCommands: () => [
      { name: "review", description: "Revisar el diff", source: "prompt" },
      { name: "review", description: "duplicado", source: "prompt" },
      { name: "deploy", source: "extension" }
    ]
  });
  assert.deepEqual(commands, [
    { name: "review", description: "Revisar el diff", source: "prompt" },
    { name: "deploy", source: "extension" }
  ]);
  assert.equal(collectSessionCommands({}), undefined);
  assert.equal(collectSessionCommands({ getCommands: () => [] }), undefined);
});

test("control server admite compact y reload y sigue rechazando comandos desconocidos", async () => {
  const seen: string[] = [];
  const control = await startControlServer({
    sessionId: "commands-unit-session",
    onCommand: async (command) => {
      seen.push(command);
      return true;
    }
  });
  const sendFrame = (frame: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const client = net.createConnection(control.endpoint, () => {
        client.write(`${JSON.stringify(frame)}\n`);
      });
      let buffer = "";
      client.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        if (buffer.includes("\n")) {
          const res = JSON.parse(buffer.split("\n")[0]);
          client.end();
          resolve(res);
        }
      });
      client.once("error", reject);
    });
  try {
    assert.equal((await sendFrame({ version: 1, kind: "control", id: "1", command: "compact" })).ok, true);
    assert.equal((await sendFrame({ version: 1, kind: "control", id: "2", command: "reload" })).ok, true);
    const bogus = await sendFrame({ version: 1, kind: "control", id: "3", command: "rm-rf" });
    assert.equal(bogus.ok, false);
    assert.equal(bogus.error, "invalid_frame");
    assert.deepEqual(seen, ["compact", "reload"]);
  } finally {
    control.stop();
  }
});

const TOKEN = "device-token-for-tests";
const auth = { Authorization: `Bearer ${TOKEN}` };

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const server: Server = createSyncServer({ registry, token: TOKEN, subagentCount: () => 0 });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(base);
  } finally {
    server.close();
  }
}

function session(over: Record<string, unknown> = {}) {
  return {
    app: "pi-session-sync",
    sessionId: "s1",
    name: "sesion-comandos",
    cwd: "/tmp",
    provider: "p",
    model: "m",
    activity: "idle",
    startedAt: 1_700_000_000,
    approvals: [],
    ...over
  };
}

test("POST /compact y /reload: 404 desconocida, 503 sin canal, 200 reenviando la orden", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-commands-http-"));
  const sockPath = path.join(dir, "control.sock");
  const received: string[] = [];
  const mockControl = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        const frame = JSON.parse(buffer.split("\n")[0]);
        received.push(frame.command);
        socket.write(
          `${JSON.stringify({ version: 1, kind: "control-result", id: frame.id, ok: true })}\n`
        );
      }
    });
  });
  await new Promise<void>((resolve) => mockControl.listen(sockPath, resolve));
  try {
    await withServer(async (base) => {
      const headers = { "content-type": "application/json", ...auth };
      const post = (route: string, body: unknown) =>
        fetch(`${base}${route}`, { method: "POST", headers, body: JSON.stringify(body) });
      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({ sessionId: "sin-canal" }))
      });
      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({ sessionId: "con-canal", control: { endpoint: sockPath } }))
      });
      for (const route of ["/compact", "/reload"]) {
        assert.equal((await post(route, { sessionId: "fantasma" })).status, 404, route);
        const sinCanal = await post(route, { sessionId: "sin-canal" });
        assert.equal(sinCanal.status, 503, route);
        assert.equal(((await sinCanal.json()) as { error?: string }).error, "no-control-channel");
        assert.equal((await post(route, { sessionId: "con-canal" })).status, 200, route);
      }
      assert.deepEqual(received, ["compact", "reload"]);
    });
  } finally {
    mockControl.close();
  }
});

test("la extensión publica commands y ejecuta compact/reload de su ctx (sin handler = error honesto)", async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  let compactCalls = 0;
  let reloadCalls = 0;
  const pi = {
    on(event: string, handler: (e: unknown, c: unknown) => unknown) {
      handlers.set(event, handler);
    },
    events: {
      on() {
        return () => {};
      }
    }
  };
  const published: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    published.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  const sendFrame = (endpoint: string, frame: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const client = net.createConnection(endpoint, () => {
        client.write(`${JSON.stringify(frame)}\n`);
      });
      let buffer = "";
      client.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        if (buffer.includes("\n")) {
          const res = JSON.parse(buffer.split("\n")[0]);
          client.end();
          resolve(res);
        }
      });
      client.once("error", reject);
    });

  try {
    extension(pi as never);
    const ctx = {
      cwd: "/tmp",
      model: { provider: "p", id: "m" },
      sessionManager: { getSessionId: () => "commands-ext-session", getSessionName: () => "sesion-comandos" },
      compact: () => {
        compactCalls += 1;
      },
      reload: async () => {
        reloadCalls += 1;
      },
      getCommands: () => [
        { name: "review", description: "Revisar el diff", source: "prompt", sourceInfo: {} },
        { name: "deploy", source: "extension", sourceInfo: {} }
      ]
    };
    await handlers.get("session_start")?.({}, ctx);

    const withCommands = published.find((p) => Array.isArray(p.commands));
    assert.ok(withCommands, "la publicación lleva los comandos de la sesión");
    assert.deepEqual(withCommands?.commands, [
      { name: "review", description: "Revisar el diff", source: "prompt" },
      { name: "deploy", source: "extension" }
    ]);
    const endpoint = (withCommands?.control as { endpoint: string })?.endpoint;
    assert.ok(endpoint);

    assert.equal(
      (await sendFrame(endpoint, { version: 1, kind: "control", id: "c-1", command: "compact" })).ok,
      true
    );
    assert.equal(compactCalls, 1);
    assert.equal(
      (await sendFrame(endpoint, { version: 1, kind: "control", id: "c-2", command: "reload" })).ok,
      true
    );
    assert.equal(reloadCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("el cliente ofrece el menú / con acciones reales y comandos insertables, sin catálogo no hay menú de comandos", () => {
  const chat = readFileSync("client/src/chat.tsx", "utf8");
  const main = readFileSync("client/src/main.tsx", "utf8");
  assert.match(main, /commands\?:/, "el snapshot del cliente conoce los comandos publicados");
  assert.match(chat, /aria-label=\{activeMenu === "at" \? "Fuentes y archivos" : "Comandos"\}/, "hay menú de comandos en el composer");
  assert.match(chat, /fetch\("\.\/compact"/, "compactar va al canal de control");
  assert.match(chat, /fetch\("\.\/reload"/, "recargar va al canal de control");
  assert.match(chat, /insertToken\(`\/\$\{/, "un comando publicado se inserta como texto");
  assert.match(chat, /replacePromptToken\(previous, promptToken, insertion\)/, "la inserción reemplaza el token activo del borrador");
});
