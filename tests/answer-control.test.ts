import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startControlServer } from "../src/extension/control-server.js";
import { forwardControl } from "../src/sync/forward.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import extension from "../src/extension/index.js";

// T7 de odd/tasks/pi-control-surface.md (R4): responder aprobaciones desde
// el teléfono. Este repo pone su mitad: POST /answer → canal de control →
 //la extensión emite "gentle-pi:external-answer" en el bus de eventos de Pi.
// La otra mitad (que la tool de gentle-pi escuche ese evento mientras está
// bloqueada en ctx.ui.custom) vive en gentle-pi: sin ella el evento pasa de
// largo y el borrador conserva la respuesta para enviarla a mano.

test("forwardControl answer lleva el texto en el frame", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-answer-fwd-"));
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
    const result = await forwardControl(sockPath, "answer", { text: "opción B" });
    assert.equal(result.ok, true);
    assert.equal(received?.command, "answer");
    assert.equal(received?.text, "opción B");
  } finally {
    server.close();
  }
});

test("control server: answer sin texto es invalid_frame; con texto llega al handler", async () => {
  const seen: unknown[] = [];
  const control = await startControlServer({
    sessionId: "answer-unit-session",
    onCommand: async (command, model, image, text) => {
      seen.push([command, text]);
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
    const sinTexto = await sendFrame({ version: 1, kind: "control", id: "a", command: "answer" });
    assert.equal(sinTexto.ok, false);
    assert.equal(sinTexto.error, "invalid_frame");
    const ok = await sendFrame({
      version: 1,
      kind: "control",
      id: "b",
      command: "answer",
      text: "la segunda"
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(seen, [["answer", "la segunda"]]);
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

test("POST /answer: 400 sin texto, 404 desconocida, 503 sin canal, 200 reenviando la respuesta", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-answer-http-"));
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
        fetch(`${base}/answer`, { method: "POST", headers, body: JSON.stringify(body) });
      const pub = (sessionId: string, over: Record<string, unknown> = {}) =>
        fetch(`${base}/publish`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            app: "pi-session-sync",
            sessionId,
            name: "sesion-answer",
            cwd: "/tmp",
            provider: "p",
            model: "m",
            activity: "idle",
            startedAt: 1_700_000_000,
            approvals: [],
            ...over
          })
        });
      await pub("sin-canal");
      await pub("con-canal", { control: { endpoint: sockPath } });

      assert.equal((await post({ sessionId: "con-canal" })).status, 400, "sin texto no hay respuesta");
      assert.equal((await post({ sessionId: "con-canal", text: "  " })).status, 400, "texto vacío no vale");
      assert.equal((await post({ sessionId: "fantasma", text: "hola" })).status, 404);
      const sinCanal = await post({ sessionId: "sin-canal", text: "hola" });
      assert.equal(sinCanal.status, 503);
      assert.equal(((await sinCanal.json()) as { error?: string }).error, "no-control-channel");

      const ok = await post({ sessionId: "con-canal", text: "Pregunta: la segunda" });
      assert.equal(ok.status, 200);
      assert.equal(received?.command, "answer");
      assert.equal(received?.text, "Pregunta: la segunda");
    });
  } finally {
    mockControl.close();
  }
});

test("la extensión emite gentle-pi:external-answer en su bus de eventos al recibir answer", async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const emitted: Array<[string, unknown]> = [];
  const pi = {
    on(event: string, handler: (e: unknown, c: unknown) => unknown) {
      handlers.set(event, handler);
    },
    events: {
      on() {
        return () => {};
      },
      emit(channel: string, data: unknown) {
        emitted.push([channel, data]);
      }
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
      model: { provider: "p", id: "m" },
      sessionManager: { getSessionId: () => "answer-ext-session", getSessionName: () => "sesion-answer" }
    };
    await handlers.get("session_start")?.({}, ctx);
    const withControl = published.find((p) => (p.control as { endpoint?: string })?.endpoint);
    const endpoint = (withControl?.control as { endpoint: string }).endpoint;

    const client = net.createConnection(endpoint, () => {
      client.write(
        `${JSON.stringify({ version: 1, kind: "control", id: "a-1", command: "answer", text: "la segunda" })}\n`
      );
    });
    const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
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
    assert.equal(reply.ok, true);
    assert.deepEqual(emitted, [["gentle-pi:external-answer", { text: "la segunda" }]]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("el cliente responde la aprobación por ./answer y el card entrega también el texto libre", () => {
  const chat = readFileSync("client/src/chat.tsx", "utf8");
  const card = readFileSync("client/src/components/primitives/ApprovalCard.tsx", "utf8");
  assert.match(chat, /fetch\("\.\/answer"/, "la respuesta sale hacia la sesión por el daemon");
  assert.match(card, /onSubmitted\?\.\(answers, custom\)/, "el texto libre del card llega al submit");
});
