import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { collectSessionModels } from "../src/extension/state.js";
import { startControlServer } from "../src/extension/control-server.js";
import { forwardControl } from "../src/sync/forward.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import extension from "../src/extension/index.js";

// T3 de odd/tasks/pi-control-surface.md: selector de modelo real. La sesión
// publica su catálogo (scopedModels o el registro completo), el teléfono
// pide un cambio y la sesión lo aplica con pi.setModel() por el canal de
// control. Sin catálogo publicado no hay selector: nada de listas inventadas.

test("collectSessionModels: scoped manda; sin scope, todo el registro; duplicados fuera", () => {
  const scoped = collectSessionModels({
    scopedModels: [
      { model: { provider: "opencode-go", id: "m1", name: "Modelo Uno" } },
      { model: { provider: "opencode-go", id: "m1", name: "Modelo Uno" } },
      { model: { provider: "anthropic", id: "m2" } }
    ],
    modelRegistry: { getAll: () => [{ provider: "x", id: "other" }] }
  });
  assert.deepEqual(scoped, [
    { provider: "opencode-go", id: "m1", name: "Modelo Uno" },
    { provider: "anthropic", id: "m2" }
  ]);

  const all = collectSessionModels({
    scopedModels: [],
    modelRegistry: { getAll: () => [{ provider: "x", id: "other", name: "Otro" }] }
  });
  assert.deepEqual(all, [{ provider: "x", id: "other", name: "Otro" }]);

  assert.equal(collectSessionModels({}), undefined, "sin fuentes no hay catálogo que publicar");
  assert.equal(collectSessionModels({ scopedModels: [], modelRegistry: {} }), undefined);
  assert.deepEqual(
    collectSessionModels({
      scopedModels: [],
      modelRegistry: {
        getAvailable: () => [{ provider: "x", id: "available", name: "Disponible" }],
        getAll: () => [{ provider: "x", id: "other", name: "Otro" }]
      }
    }),
    [{ provider: "x", id: "available", name: "Disponible" }],
    "prefiere getAvailable() al catálogo completo"
  );
});

test("forwardControl set-model lleva el modelo en el frame", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-model-fwd-"));
  const sockPath = path.join(dir, "control.sock");
  let received: Record<string, unknown> | null = null;
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        received = JSON.parse(buffer.split("\n")[0]);
        socket.write(
          `${JSON.stringify({ version: 1, kind: "control-result", id: received.id, ok: true })}\n`
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(sockPath, resolve));
  try {
    const result = await forwardControl(sockPath, "set-model", {
      model: { provider: "opencode-go", id: "m1" }
    });
    assert.equal(result.ok, true);
    assert.equal(received?.command, "set-model");
    assert.deepEqual(received?.model, { provider: "opencode-go", id: "m1" });
  } finally {
    server.close();
  }
});

test("control server: set-model sin modelo es invalid_frame; con modelo llega al handler", async () => {
  const seen: unknown[] = [];
  const control = await startControlServer({
    sessionId: "model-unit-session",
    onCommand: async (command, model) => {
      seen.push([command, model]);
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
    const sinModelo = await sendFrame({ version: 1, kind: "control", id: "a", command: "set-model" });
    assert.equal(sinModelo.ok, false);
    assert.equal(sinModelo.error, "invalid_frame");

    const conModelo = await sendFrame({
      version: 1,
      kind: "control",
      id: "b",
      command: "set-model",
      model: { provider: "opencode-go", id: "m1" }
    });
    assert.equal(conModelo.ok, true);
    assert.deepEqual(seen, [["set-model", { provider: "opencode-go", id: "m1" }]]);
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
    name: "sesion-modelo",
    cwd: "/tmp",
    provider: "opencode-go",
    model: "m1",
    activity: "idle",
    startedAt: 1_700_000_000,
    approvals: [],
    ...over
  };
}

test("POST /model: 400 sin provider/id, 404 sesión desconocida, 503 sin canal, 200 con cambio aplicado", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-model-http-"));
  const sockPath = path.join(dir, "control.sock");
  let received: Record<string, unknown> | null = null;
  const mockControl = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        received = JSON.parse(buffer.split("\n")[0]);
        socket.write(
          `${JSON.stringify({ version: 1, kind: "control-result", id: received.id, ok: true })}\n`
        );
      }
    });
  });
  await new Promise<void>((resolve) => mockControl.listen(sockPath, resolve));

  try {
    await withServer(async (base) => {
      const headers = { "content-type": "application/json", ...auth };
      const post = (body: unknown) =>
        fetch(`${base}/model`, { method: "POST", headers, body: JSON.stringify(body) });

      assert.equal((await post({ sessionId: "s1" })).status, 400, "faltan provider/id");

      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({ sessionId: "sin-canal" }))
      });
      assert.equal((await post({ sessionId: "fantasma", provider: "p", id: "m" })).status, 404);
      const sinCanal = await post({ sessionId: "sin-canal", provider: "p", id: "m" });
      assert.equal(sinCanal.status, 503);
      assert.equal(((await sinCanal.json()) as { error?: string }).error, "no-control-channel");

      await fetch(`${base}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify(session({ sessionId: "con-canal", control: { endpoint: sockPath } }))
      });
      const ok = await post({ sessionId: "con-canal", provider: "opencode-go", id: "m2" });
      assert.equal(ok.status, 200);
      assert.equal(received?.command, "set-model");
      assert.deepEqual(received?.model, { provider: "opencode-go", id: "m2" });
    });
  } finally {
    mockControl.close();
  }
});

test("la extensión publica models y aplica set-model con pi.setModel (false = model_unavailable)", async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const setModelCalls: unknown[] = [];
  let setModelResult = true;
  const pi = {
    on(event: string, handler: (e: unknown, c: unknown) => unknown) {
      handlers.set(event, handler);
    },
    events: {
      on() {
        return () => {};
      }
    },
    setModel: async (model: unknown) => {
      setModelCalls.push(model);
      return setModelResult;
    }
  };
  const published: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    published.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    extension(pi as never);
    const ctx = {
      cwd: "/tmp",
      model: { provider: "opencode-go", id: "m1" },
      scopedModels: [
        { model: { provider: "opencode-go", id: "m1", name: "Modelo Uno" } },
        { model: { provider: "anthropic", id: "m2" } }
      ],
      modelRegistry: { getAll: () => [{ provider: "x", id: "other" }], find: () => undefined },
      sessionManager: { getSessionId: () => "model-ext-session", getSessionName: () => "sesion-modelo" }
    };
    await handlers.get("session_start")?.({}, ctx);

    const withModels = published.find((p) => Array.isArray(p.models));
    assert.ok(withModels, "la publicación lleva el catálogo de modelos");
    assert.deepEqual(withModels?.models, [
      { provider: "opencode-go", id: "m1", name: "Modelo Uno" },
      { provider: "anthropic", id: "m2" }
    ]);
    const endpoint = (withModels?.control as { endpoint: string })?.endpoint;
    assert.ok(endpoint, "y el endpoint de control");

    const sendFrame = (frame: Record<string, unknown>) =>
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

    const ok = await sendFrame({
      version: 1,
      kind: "control",
      id: "m-1",
      command: "set-model",
      model: { provider: "anthropic", id: "m2" }
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(setModelCalls[0], { provider: "anthropic", id: "m2" });

    setModelResult = false;
    const sinAuth = await sendFrame({
      version: 1,
      kind: "control",
      id: "m-2",
      command: "set-model",
      model: { provider: "anthropic", id: "m2" }
    });
    assert.equal(sinAuth.ok, false);
    assert.equal(sinAuth.error, "model_unavailable");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("el cliente ofrece el selector solo con catálogo y pide el cambio a ./model", () => {
  const chat = readFileSync("client/src/chat.tsx", "utf8");
  const main = readFileSync("client/src/main.tsx", "utf8");
  assert.match(main, /models\?:/, "el snapshot del cliente conoce el catálogo publicado");
  assert.match(chat, /aria-label="Cambiar modelo"/, "hay un control de modelo en el composer");
  assert.match(chat, /fetch\("\.\/model"/, "el cambio va al canal de control del daemon");
  assert.match(chat, /models\?\.length/, "sin catálogo el selector no se monta");
});
