import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  isImageMimeAllowed,
  MAX_IMAGE_BASE64_CHARS,
  planImageResize
} from "../client/src/lib/attachment.ts";
import { startControlServer } from "../src/extension/control-server.js";
import { forwardControl } from "../src/sync/forward.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import extension from "../src/extension/index.js";

// T6 de odd/tasks/pi-control-surface.md: adjuntar una imagen desde el
// teléfono. Viaja en base64 por el canal de control propio (con el tope
// de frame ampliado solo para este comando) y la sesión la entrega con
// pi.sendUserMessage como contenido de imagen. El cliente la achica antes
// de enviar: el cuerpo HTTP del daemon tiene tope de 1 MiB.

test("planImageResize achica al lado mayor sin agrandar ni deformar", () => {
  assert.deepEqual(planImageResize(4000, 3000), { width: 1568, height: 1176 });
  assert.deepEqual(planImageResize(800, 600), { width: 800, height: 600 }, "chica queda como está");
  assert.deepEqual(planImageResize(1000, 4000), { width: 392, height: 1568 });
  assert.ok(MAX_IMAGE_BASE64_CHARS <= 900_000, "el base64 entra en el cuerpo de 1 MiB del daemon");
});

test("solo pasan jpeg/png/webp/gif", () => {
  assert.equal(isImageMimeAllowed("image/jpeg"), true);
  assert.equal(isImageMimeAllowed("image/png"), true);
  assert.equal(isImageMimeAllowed("image/webp"), true);
  assert.equal(isImageMimeAllowed("image/gif"), true);
  assert.equal(isImageMimeAllowed("image/svg+xml"), false, "svg es superficie de script, no imagen");
  assert.equal(isImageMimeAllowed("application/pdf"), false);
  assert.equal(isImageMimeAllowed(""), false);
});

test("forwardControl send-image lleva la imagen en el frame", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-image-fwd-"));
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
    const result = await forwardControl(sockPath, "send-image", {
      image: { mediaType: "image/jpeg", data: "QUJD" }
    });
    assert.equal(result.ok, true);
    assert.equal(received?.command, "send-image");
    assert.deepEqual(received?.image, { mediaType: "image/jpeg", data: "QUJD" });
  } finally {
    server.close();
  }
});

test("control server: send-image sin data válida es invalid_frame; con data llega al handler", async () => {
  const seen: unknown[] = [];
  const control = await startControlServer({
    sessionId: "image-unit-session",
    onCommand: async (command, model, image) => {
      seen.push([command, model, image]);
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
    const sinData = await sendFrame({ version: 1, kind: "control", id: "a", command: "send-image" });
    assert.equal(sinData.ok, false);
    assert.equal(sinData.error, "invalid_frame");
    const svg = await sendFrame({
      version: 1,
      kind: "control",
      id: "b",
      command: "send-image",
      image: { mediaType: "image/svg+xml", data: "PHN2Zz4=" }
    });
    assert.equal(svg.ok, false, "svg no pasa ni por el canal");
    const ok = await sendFrame({
      version: 1,
      kind: "control",
      id: "c",
      command: "send-image",
      image: { mediaType: "image/png", data: "QUJD" }
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(seen, [["send-image", undefined, { mediaType: "image/png", data: "QUJD" }]]);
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

test("POST /image: 400 datos inválidos, 404 desconocida, 503 sin canal, 200 reenviando la imagen", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-image-http-"));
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
        fetch(`${base}/image`, { method: "POST", headers, body: JSON.stringify(body) });
      const pub = (sessionId: string, over: Record<string, unknown> = {}) =>
        fetch(`${base}/publish`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            app: "pi-session-sync",
            sessionId,
            name: "sesion-imagen",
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

      assert.equal((await post({ sessionId: "con-canal" })).status, 400, "faltan mediaType/data");
      assert.equal(
        (await post({ sessionId: "con-canal", mediaType: "image/svg+xml", data: "QUJD" })).status,
        400,
        "svg rechazado"
      );
      assert.equal(
        (await post({ sessionId: "fantasma", mediaType: "image/png", data: "QUJD" })).status,
        404
      );
      const sinCanal = await post({ sessionId: "sin-canal", mediaType: "image/png", data: "QUJD" });
      assert.equal(sinCanal.status, 503);
      assert.equal(((await sinCanal.json()) as { error?: string }).error, "no-control-channel");

      const ok = await post({
        sessionId: "con-canal",
        mediaType: "image/jpeg",
        data: "QUJD",
        text: "mirá esto"
      });
      assert.equal(ok.status, 200);
      assert.equal(received?.command, "send-image");
      assert.deepEqual(received?.image, { mediaType: "image/jpeg", data: "QUJD", text: "mirá esto" });
    });
  } finally {
    mockControl.close();
  }
});

test("la extensión entrega la imagen con sendUserMessage (texto primero; default si no hay caption)", async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const sent: unknown[] = [];
  const pi = {
    on(event: string, handler: (e: unknown, c: unknown) => unknown) {
      handlers.set(event, handler);
    },
    events: {
      on() {
        return () => {};
      }
    },
    sendUserMessage: async (content: unknown, options: unknown) => {
      sent.push([content, options]);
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
      sessionManager: { getSessionId: () => "image-ext-session", getSessionName: () => "sesion-imagen" }
    };
    await handlers.get("session_start")?.({}, ctx);
    const withControl = published.find((p) => (p.control as { endpoint?: string })?.endpoint);
    const endpoint = (withControl?.control as { endpoint: string }).endpoint;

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
      id: "i-1",
      command: "send-image",
      image: { mediaType: "image/jpeg", data: "QUJD", text: "mirá esto" }
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(sent[0], [
      [
        { type: "text", text: "mirá esto" },
        { type: "image", data: "QUJD", mediaType: "image/jpeg" }
      ],
      { deliverAs: "followUp" }
    ]);

    const sinTexto = await sendFrame({
      version: 1,
      kind: "control",
      id: "i-2",
      command: "send-image",
      image: { mediaType: "image/png", data: "QUJD" }
    });
    assert.equal(sinTexto.ok, true);
    const second = sent[1] as [Array<{ type: string; text?: string }>, unknown];
    assert.equal(second[0][0].type, "text");
    assert.ok((second[0][0].text ?? "").length > 0, "sin caption hay un texto por defecto");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("el cliente adjunta desde el selector de imagen, achica con canvas y pide ./image", () => {
  const chat = readFileSync("client/src/chat.tsx", "utf8");
  assert.match(chat, /aria-label="Adjuntar imagen"/);
  assert.match(chat, /accept="image\/\*"/);
  assert.match(chat, /planImageResize\(/);
  assert.match(chat, /fetch\("\.\/image"/);
});

test("el composer acepta imágenes pegadas desde el portapapeles", () => {
  const chat = readFileSync("client/src/chat.tsx", "utf8");
  assert.match(chat, /onPaste=/);
  assert.match(chat, /clipboardData/);
  assert.match(chat, /item\.kind === "file"/);
  assert.match(chat, /pendingImage/);
  assert.match(chat, /Quitar imagen adjunta/);
});
