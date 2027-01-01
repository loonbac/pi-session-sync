import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import { readThreadEntries, readTodoState } from "../src/shared/thread.js";

const TOKEN = "device-token-for-tests";
const auth = { Authorization: `Bearer ${TOKEN}` };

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

async function withServer(run: (base: string, port: number) => Promise<void>): Promise<void> {
  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const server: Server = createSyncServer({ registry, token: TOKEN, subagentCount: () => 0 });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`, port);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("GET /events requires the device token", async () => {
  await withServer(async (base) => {
    const denied = await fetch(`${base}/events`);
    assert.equal(denied.status, 401);
  });
});

test("GET /events pushes the aggregate when a session publishes", async () => {
  await withServer(async (base) => {
    const controller = new AbortController();
    const response = await fetch(`${base}/events`, { headers: auth, signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle: string): Promise<string> => {
      const deadline = Date.now() + 4000;
      while (!buffer.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`timeout waiting for ${needle}: ${buffer}`);
        const { value, done } = await reader.read();
        if (done) throw new Error("stream ended");
        buffer += decoder.decode(value, { stream: true });
      }
      return buffer;
    };
    await readUntil("event: sessions");
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(session({ sessionId: "sse-1" }))
    });
    const seen = await readUntil("sse-1");
    assert.match(seen, /event: sessions/);
    controller.abort();
  });
});

test("GET /events keeps the stream alive across broadcasts larger than Node's 16KB write highWaterMark", async () => {
  await withServer(async (base) => {
    const bigModels = Array.from({ length: 60 }, (_, i) => ({
      provider: "opencode-go",
      id: `model-${i}-${"x".repeat(400)}`,
      name: `Model ${i}`,
      contextWindow: 200_000
    }));
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(session({ sessionId: "sse-big", models: bigModels, commands: [] }))
    });
    const controller = new AbortController();
    const response = await fetch(`${base}/events`, { headers: auth, signal: controller.signal });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle: string, from = 0): Promise<number> => {
      const deadline = Date.now() + 4000;
      while (!buffer.includes(needle, from)) {
        if (Date.now() > deadline) throw new Error(`timeout waiting for ${needle}`);
        const { value, done } = await reader.read();
        assert.equal(done, false, "SSE stream must not end on a large broadcast");
        buffer += decoder.decode(value, { stream: true });
      }
      return buffer.indexOf(needle, from);
    };
    const firstAt = await readUntil("sse-big");
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(session({ sessionId: "sse-big", models: bigModels, commands: [], activity: "idle" }))
    });
    await readUntil("sse-big", firstAt + 1);
    controller.abort();
  });
});

test("/sessions answers 304 when If-None-Match matches", async () => {
  await withServer(async (base) => {
    const first = await fetch(`${base}/sessions`, { headers: auth });
    assert.equal(first.status, 200);
    const etag = first.headers.get("etag");
    assert.ok(etag, "la respuesta trae ETag");
    const second = await fetch(`${base}/sessions`, { headers: { ...auth, "If-None-Match": etag! } });
    assert.equal(second.status, 304);
    assert.equal((await second.text()).length, 0);
  });
});

test("gzip compresses JSON when the client accepts it", async () => {
  await withServer(async (base, port) => {
    const payload = JSON.stringify(
      Array.from({ length: 40 }, (_, i) => session({ sessionId: `g-${i}`, cwd: `/home/loonbac/Proyectos/proyecto-${i}` }))
    );
    for (const item of JSON.parse(payload)) {
      await fetch(`${base}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify(item)
      });
    }
    const body = await new Promise<{ headers: http.IncomingHttpHeaders; raw: Buffer }>((resolve, reject) => {
      http
        .get(
          { host: "127.0.0.1", port, path: "/sessions", headers: { ...auth, "Accept-Encoding": "gzip" } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => resolve({ headers: res.headers, raw: Buffer.concat(chunks) }));
          }
        )
        .on("error", reject);
    });
    assert.equal(body.headers["content-encoding"], "gzip");
    const decoded = JSON.parse(zlib.gunzipSync(body.raw).toString("utf8")) as { sessions: unknown[] };
    assert.equal(decoded.sessions.length, 40);
  });
});

test("transcript cache refreshes when the file grows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-thread-cache-"));
  try {
    const project = path.join(dir, "proj");
    fs.mkdirSync(project, { recursive: true });
    const file = path.join(project, "2026-01-01T00-00-00_s1.jsonl");
    const line = (id: string, text: string) =>
      JSON.stringify({
        type: "message",
        id,
        timestamp: `2026-01-01T00:00:0${id.slice(-1)}Z`,
        message: { role: "user", content: [{ type: "text", text }] }
      });
    fs.writeFileSync(file, `${line("m1", "uno")}\n`);
    assert.equal(readThreadEntries(dir, "s1")?.length, 1);
    fs.appendFileSync(file, `${line("m2", "dos")}\n`);
    const after = readThreadEntries(dir, "s1");
    assert.equal(after?.length, 2, "una línea nueva invalida la caché por tamaño/mtime");
    assert.equal(after?.[1].text, "dos");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /events is rejected and never opens a stream", async () => {
  await withServer(async (base) => {
    const denied = await fetch(`${base}/events`, { method: "POST" });
    assert.equal(denied.status, 401, "sin token ni siquiera un POST llega al handler SSE");
    const allowed = await fetch(`${base}/events`, { method: "POST", headers: auth });
    assert.equal(allowed.status, 405, "con token, /events solo acepta GET");
    const text = await allowed.text();
    assert.equal(text.includes("event: sessions"), false, "no filtra el agregado");
  });
});

test("gzip;q=0 is honored and the body stays uncompressed", async () => {
  await withServer(async (base, port) => {
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(session({ sessionId: "q0", name: "x".repeat(700) }))
    });
    const headers = await new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
      http
        .get(
          { host: "127.0.0.1", port, path: "/sessions", headers: { ...auth, "Accept-Encoding": "gzip;q=0, *;q=1" } },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.headers));
          }
        )
        .on("error", reject);
    });
    assert.equal(headers["content-encoding"], undefined, "q=0 significa que el cliente rechaza gzip");
  });
});

test("the ETag changes when the response body changes", async () => {
  await withServer(async (base) => {
    const first = await fetch(`${base}/sessions`, { headers: auth });
    const etag1 = first.headers.get("etag");
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(session({ sessionId: "etag-2" }))
    });
    const second = await fetch(`${base}/sessions`, { headers: { ...auth, "If-None-Match": etag1! } });
    assert.equal(second.status, 200, "un cuerpo distinto no puede responder 304");
    assert.notEqual(second.headers.get("etag"), etag1);
  });
});

test("user images travel as attachments and the [Image#N] tag is stripped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-thread-image-"));
  try {
    const project = path.join(dir, "proj");
    fs.mkdirSync(project, { recursive: true });
    const file = path.join(project, "2026-01-01T00-00-00_s2.jsonl");
    const line = JSON.stringify({
      type: "message",
      id: "m1",
      timestamp: "2026-01-01T00:00:01Z",
      message: {
        role: "user",
        content: [
          { type: "text", text: "[Image#3] mira esto" },
          { type: "image", data: "QUJD", mimeType: "image/png" }
        ]
      }
    });
    fs.writeFileSync(file, `${line}\n`);
    const entries = readThreadEntries(dir, "s2");
    assert.equal(entries?.length, 1);
    assert.equal(entries?.[0].text, "mira esto");
    assert.deepEqual(entries?.[0].images, [{ mediaType: "image/png", data: "QUJD" }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("assistant tool calls keep their arguments and attach tool results", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-thread-tools-"));
  try {
    const project = path.join(dir, "proj");
    fs.mkdirSync(project, { recursive: true });
    const file = path.join(project, "2026-01-01T00-00-00_s3.jsonl");
    const lines = [
      JSON.stringify({
        type: "message",
        id: "a1",
        timestamp: "2026-01-01T00:00:01Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls -la" } }
          ]
        }
      }),
      JSON.stringify({
        type: "message",
        id: "r1",
        timestamp: "2026-01-01T00:00:02Z",
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "bash",
          content: [{ type: "text", text: "total 0\narchivo.txt" }]
        }
      })
    ];
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    const entries = readThreadEntries(dir, "s3");
    assert.equal(entries?.length, 1);
    assert.equal(entries?.[0].tools?.[0].name, "bash");
    assert.equal(entries?.[0].tools?.[0].arguments.command, "ls -la");
    assert.match(entries?.[0].tools?.[0].output ?? "", /archivo\.txt/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("approval confirm messages and questions survive publish and aggregate", async () => {
  await withServer(async (base) => {
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(
        session({
          sessionId: "confirm-1",
          approvals: [
            { id: "confirm:1", kind: "confirm", summary: "Allow delivery action?", message: "rm -rf /tmp/x", askedAt: 1 },
            { id: "q:1", kind: "choice", summary: "Pick", askedAt: 2, questions: [{ q: "Pick", type: "radio", options: ["A", "B"] }] }
          ]
        })
      )
    });
    const body = (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as {
      sessions: Array<{ approvals: Array<{ message?: string; questions?: Array<{ options: string[] }> }> }>;
    };
    const approval = body.sessions.find((s) => s.sessionId === "confirm-1")?.approvals ?? [];
    assert.equal(approval[0].message, "rm -rf /tmp/x");
    assert.deepEqual(approval[1].questions?.[0].options, ["A", "B"]);
  });
});


test("the latest todo snapshot is read from the transcript", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-todo-"));
  try {
    const project = path.join(dir, "proj");
    fs.mkdirSync(project, { recursive: true });
    const file = path.join(project, "2026-01-01T00-00-00_s4.jsonl");
    const todoLine = (tasks: unknown[]) =>
      JSON.stringify({
        type: "message",
        id: `t-${Math.random()}`,
        timestamp: "2026-01-01T00:00:01Z",
        message: { role: "toolResult", toolName: "todo", content: [], details: { gentleTodo: { tasks, nextId: 9, updatedTurn: 1 } } }
      });
    fs.writeFileSync(
      file,
      `${todoLine([{ id: 1, title: "Vieja", status: "pending" }])}\n${todoLine([
        { id: 1, title: "Primera", status: "done" },
        { id: 2, title: "En curso", status: "in_progress", note: "escribiendo" },
        { id: 3, title: "Bloqueada", status: "blocked", note: "espera" }
      ])}\n`
    );
    const tasks = readTodoState(dir, "s4");
    assert.equal(tasks.length, 3);
    assert.equal(tasks[0].status, "done");
    assert.equal(tasks[1].note, "escribiendo");
    assert.equal(tasks[2].title, "Bloqueada");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("published commands and models survive the daemon aggregate", async () => {
  await withServer(async (base) => {
    await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify(
        session({
          sessionId: "cmds-1",
          models: [{ provider: "p", id: "m", name: "Modelo" }],
          commands: [{ name: "compact", description: "Compactar", source: "extension" }]
        })
      )
    });
    const body = (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as {
      sessions: Array<{ commands?: Array<{ name: string }>; models?: Array<{ id: string }> }>;
    };
    const found = body.sessions.find((s) => s.sessionId === "cmds-1");
    assert.equal(found?.commands?.[0].name, "compact");
    assert.equal(found?.models?.[0].id, "m");
  });
});
