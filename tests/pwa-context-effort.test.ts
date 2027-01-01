import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readThreadEntries } from "../src/shared/thread.js";
import registerExtension from "../src/extension/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(here, "..", rel), "utf8");

test("readThreadEntries exposes per-turn token usage and model from the transcript", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-context-usage-"));
  try {
    const lines = [
      {
        type: "message",
        id: "m1",
        timestamp: "2026-12-30T10:00:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "hola" }] }
      },
      {
        type: "message",
        id: "m2",
        timestamp: "2026-12-30T10:00:05.000Z",
        message: {
          role: "assistant",
          model: "muse-ember-1.1",
          provider: "opencode-go",
          content: [{ type: "text", text: "respuesta con uso" }],
          usage: { input: 33462, output: 1786, cacheRead: 12000, cacheWrite: 500, totalTokens: 46748 }
        }
      },
      {
        type: "message",
        id: "m3",
        timestamp: "2026-12-30T10:00:09.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "sin uso registrado" }] }
      }
    ];
    mkdirSync(join(dir, "proj"), { recursive: true });
    writeFileSync(
      join(dir, "proj", "2026-12-30T10-00-00-000Z_sess-usage.jsonl"),
      lines.map((line) => JSON.stringify(line)).join("\n")
    );

    const entries = readThreadEntries(dir, "sess-usage")!;
    assert.ok(entries);
    const withUsage = entries.find((entry) => entry.id === "m2")!;
    assert.deepEqual(withUsage.usage, {
      input: 33462,
      output: 1786,
      cacheRead: 12000,
      cacheWrite: 500,
      totalTokens: 46748
    });
    assert.equal(withUsage.model, "muse-ember-1.1");
    const withoutUsage = entries.find((entry) => entry.id === "m3")!;
    assert.equal(withoutUsage.usage, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("context chip, effort selector, /thinking endpoint and extension handler are wired", () => {
  const chat = source("client/src/chat.tsx");
  const server = source("src/sync/server.ts");
  const extension = source("src/extension/index.ts");
  const controlServer = source("src/extension/control-server.ts");
  const types = source("src/shared/types.ts");

  assert.ok(chat.includes("Contexto usado"), "panel de contexto en el composer");
  assert.ok(chat.includes("Esfuerzo de razonamiento"), "selector de esfuerzo en el panel");
  assert.ok(chat.includes('fetch("./thinking"'), "el cliente aplica el esfuerzo vía POST /thinking");
  assert.ok(chat.includes("contextUsage"), "el chip calcula el uso desde las entries con usage");
  assert.match(chat, /w-\[300px\][^\n]*max-h-\[70vh\]/, "panel de contexto compacto (300px, alto por contenido)");
  assert.doesNotMatch(chat, /absolute inset-x-0 bottom-full z-20 mb-2 max-h-\[70vh\]/, "sin panel a todo el ancho del composer");
  assert.doesNotMatch(chat, /absolute right-0 bottom-full z-20 mb-2 w-\[300px\]/, "el panel de contexto no va pegado a right-0 lejos del chip Ctx");
  assert.ok(chat.includes("contextMenuPos"), "el panel de contexto se ancla a su propio chip Ctx");
  assert.match(chat, /flex flex-wrap gap-1\.5" role="listbox"/, "los niveles de esfuerzo van en chips compactos, no en lista vertical gigante");
  assert.match(chat, /1_000_000|1000_000|1e6/, "formatTokenCount formatea millones (1M en vez de 1049k)");
  assert.ok(chat.includes("threadThinkingLevel"), "chat lee thinkingLevel de /thread como respaldo");
  assert.match(chat, /const canStop = \(working !== "" \|\| hasActiveTodo\)/, "tarea en curso habilita el botón Detener");

  assert.ok(server.includes('path === "/thinking"'), "endpoint /thinking en el daemon");
  assert.ok(server.includes('"set-thinking-level"'), "comando de control set-thinking-level");
  assert.ok(server.includes("contextWindow"), "el daemon preserva la ventana de contexto del catálogo");

  assert.ok(extension.includes("setThinkingLevel"), "la extensión aplica pi.setThinkingLevel");
  assert.ok(controlServer.includes('"set-thinking-level"'), "el socket de control admite set-thinking-level");
  assert.ok(types.includes("THINKING_LEVELS"), "niveles compartidos tipados");
});

test("extension publishes initial thinkingLevel from getThinkingLevel and updates on thinking_level_select", async () => {
  const published: Array<{ thinkingLevel?: string }> = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/publish" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        try {
          published.push(JSON.parse(body) as { thinkingLevel?: string });
        } catch {
          // ignore
        }
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;

  const prev = {
    url: process.env.PI_SYNC_URL,
    host: process.env.PI_SYNC_HOST,
    port: process.env.PI_SYNC_PORT,
    token: process.env.PI_SYNC_TOKEN,
    inbox: process.env.PI_SYNC_INBOX
  };
  delete process.env.PI_SYNC_URL;
  process.env.PI_SYNC_HOST = "127.0.0.1";
  process.env.PI_SYNC_PORT = String(port);
  process.env.PI_SYNC_TOKEN = "test-token";
  process.env.PI_SYNC_INBOX = "0";

  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const pi = {
    getThinkingLevel: () => "max",
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    events: {
      on() {
        return () => undefined;
      }
    }
  };
  const ctx = {
    cwd: "/tmp/port",
    model: { provider: "opencode-go", id: "muse-ember-1.1" },
    sessionManager: {
      getSessionId: () => "sess-thinking-1",
      getSessionName: () => "Test thinking"
    }
  };
  const emit = async (eventName: string, payload: unknown = {}) => {
    for (const fn of handlers.get(eventName) ?? []) {
      await fn(payload, ctx);
    }
  };

  try {
    registerExtension(pi as never);
    await emit("session_start");
    assert.equal(published[published.length - 1]?.thinkingLevel, "max", "publica thinkingLevel inicial desde getThinkingLevel");

    await emit("thinking_level_select", { level: "high", previousLevel: "max" });
    assert.equal(published[published.length - 1]?.thinkingLevel, "high", "actualiza thinkingLevel cuando cambia en la sesión");

    await emit("session_shutdown");
  } finally {
    if (prev.url === undefined) delete process.env.PI_SYNC_URL; else process.env.PI_SYNC_URL = prev.url;
    if (prev.host === undefined) delete process.env.PI_SYNC_HOST; else process.env.PI_SYNC_HOST = prev.host;
    if (prev.port === undefined) delete process.env.PI_SYNC_PORT; else process.env.PI_SYNC_PORT = prev.port;
    if (prev.token === undefined) delete process.env.PI_SYNC_TOKEN; else process.env.PI_SYNC_TOKEN = prev.token;
    if (prev.inbox === undefined) delete process.env.PI_SYNC_INBOX; else process.env.PI_SYNC_INBOX = prev.inbox;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
