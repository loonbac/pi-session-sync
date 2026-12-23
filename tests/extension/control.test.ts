import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import extension from "../../src/extension/index.js";

type Handler = (event: unknown, ctx: unknown) => Promise<void> | void;

function createMockPi() {
  const handlers = new Map<string, Handler>();
  const eventHandlers = new Map<string, ((data: unknown) => void)[]>();
  return {
    api: {
      on(event: string, handler: Handler) { handlers.set(event, handler); },
      events: {
        on(channel: string, handler: (data: unknown) => void) {
          const list = eventHandlers.get(channel) ?? [];
          list.push(handler);
          eventHandlers.set(channel, list);
          return () => {};
        }
      }
    },
    handlers,
    emit(channel: string, data: unknown) {
      for (const handler of eventHandlers.get(channel) ?? []) handler(data);
    }
  };
}

interface Recorder {
  calls: { url: string; body: Record<string, unknown> }[];
  restore: () => void;
}

function interceptFetch(): Recorder {
  const calls: Recorder["calls"] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function sendFrame(endpoint: string, frame: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(endpoint, () => {
      client.write(`${JSON.stringify(frame)}\n`);
    });
    let buffer = "";
    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        try {
          const res = JSON.parse(buffer.split("\n")[0]);
          client.end();
          resolve(res);
        } catch (e) {
          client.destroy();
          reject(e);
        }
      }
    });
    client.once("error", reject);
  });
}

test("extension control server: publishes control.endpoint, handles abort, rejects invalid frames, cleans up on shutdown", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();

  let abortCalled = false;
  const ctx = {
    cwd: "/home/loonbac/Proyectos/pi-custom",
    model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
    sessionManager: {
      getSessionId: () => "session-control-123",
      getSessionName: () => "pi-custom"
    },
    abort: () => {
      abortCalled = true;
    }
  };

  try {
    await pi.handlers.get("session_start")!({}, ctx);

    const publishes = recorder.calls.filter((c) => c.url.endsWith("/publish"));
    assert.ok(publishes.length >= 1, "session_start must publish");
    const latest = publishes[0].body;

    assert.ok(latest.control, "published payload must carry control object");
    const endpoint = (latest.control as { endpoint: string }).endpoint;
    assert.ok(typeof endpoint === "string" && endpoint.length > 0, "control.endpoint must be a non-empty string");
    assert.ok(fs.existsSync(endpoint), "control socket file must exist on disk");

    // Connect to control endpoint and send abort
    const abortRes = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "req-1",
      command: "abort"
    });
    assert.equal(abortRes.version, 1);
    assert.equal(abortRes.kind, "control-result");
    assert.equal(abortRes.id, "req-1");
    assert.equal(abortRes.ok, true);
    assert.equal(abortCalled, true, "ctx.abort() must be called");

    // Connect and send an invalid frame (unknown command)
    const invalidRes = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "req-2",
      command: "unknown_command"
    });
    assert.equal(invalidRes.version, 1);
    assert.equal(invalidRes.kind, "control-result");
    assert.equal(invalidRes.id, "req-2");
    assert.equal(invalidRes.ok, false);
    assert.equal(invalidRes.error, "invalid_frame");

    // On shutdown, socket file must be removed
    await pi.handlers.get("session_shutdown")!({}, ctx);
    assert.equal(fs.existsSync(endpoint), false, "socket file must be removed on session_shutdown");
  } finally {
    recorder.restore();
  }
});

test("extension control server: the daemon's `send` command becomes a follow-up user message", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const sent: Array<{ content: unknown; options: unknown }> = [];
  (pi.api as { sendUserMessage?: unknown }).sendUserMessage = async (content: unknown, options: unknown) => {
    sent.push({ content, options });
  };
  const recorder = interceptFetch();

  const ctx = {
    cwd: "/home/loonbac/Proyectos/pi-custom",
    sessionManager: {
      getSessionId: () => "session-send-1",
      getSessionName: () => "pi-custom"
    }
  };

  try {
    await pi.handlers.get("session_start")!({}, ctx);
    const publishes = recorder.calls.filter((c) => c.url.endsWith("/publish"));
    const latest = publishes[publishes.length - 1].body;
    const endpoint = (latest.control as { endpoint: string }).endpoint;

    const res = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "send-1",
      command: "send",
      text: "hola desde la PWA"
    });
    assert.equal(res.ok, true, "un frame `send` con texto se acepta");
    assert.deepEqual(sent[0].content, [{ type: "text", text: "hola desde la PWA" }]);
    assert.deepEqual(sent[0].options, { deliverAs: "followUp" });

    // Sin texto no hay mensaje: rechazo con la misma marca que el resto.
    const empty = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "send-2",
      command: "send"
    });
    assert.equal(empty.ok, false);
    assert.equal(empty.error, "invalid_frame");
    assert.equal(sent.length, 1, "el frame rechazado no invoca a sendUserMessage");

    // Y una sesión sin sendUserMessage lo dice con su propio error.
    (pi.api as { sendUserMessage?: unknown }).sendUserMessage = undefined;
    const noHandler = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "send-3",
      command: "send",
      text: "hola"
    });
    assert.equal(noHandler.ok, false);
    assert.equal(noHandler.error, "no_send_handler");

    await pi.handlers.get("session_shutdown")!({}, ctx);
  } finally {
    recorder.restore();
  }
});
