import test from "node:test";
import assert from "node:assert/strict";
import extension from "../../src/extension/index.js";

type Handler = (event: unknown, ctx: unknown) => Promise<void> | void;

function createMockPi() {
  const handlers = new Map<string, Handler>();
  return {
    api: {
      on(event: string, handler: Handler) {
        handlers.set(event, handler);
      },
      events: {
        on() {
          return () => {};
        }
      }
    },
    handlers
  };
}

function createCtx() {
  return {
    cwd: "/home/loonbac/Proyectos/pi-custom",
    model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
    sessionManager: {
      getSessionId: () => "session-msg-update",
      getSessionName: () => "pi-custom"
    },
    isIdle: () => true
  };
}

function interceptFetch() {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("message_update text_delta publishes livePartial when provider_stream_event is absent", async () => {
  const rec = interceptFetch();
  const prevUrl = process.env.PI_SYNC_URL;
  const prevToken = process.env.PI_SYNC_TOKEN;
  process.env.PI_SYNC_URL = "http://127.0.0.1:42991";
  process.env.PI_SYNC_TOKEN = "tok-test";
  try {
    const mock = createMockPi();
    extension(mock.api);
    const ctx = createCtx();
    await mock.handlers.get("session_start")?.({}, ctx);
    await mock.handlers.get("agent_start")?.({}, ctx);

    const onUpdate = mock.handlers.get("message_update");
    assert.ok(onUpdate, "extension registers message_update listener");
    await onUpdate({ assistantMessageEvent: { type: "text_delta", delta: "Hola " } }, ctx);
    await onUpdate({ assistantMessageEvent: { type: "text_delta", delta: "mundo" } }, ctx);
    await wait(200);

    const partials = rec.calls
      .filter((c) => c.url.endsWith("/publish") && c.body.livePartial)
      .map((c) => (c.body.livePartial as { text: string }).text);
    assert.ok(partials.includes("Hola mundo"), `expected livePartial "Hola mundo", got ${JSON.stringify(partials)}`);

    await mock.handlers.get("agent_end")?.({}, ctx);
    await mock.handlers.get("session_shutdown")?.({}, ctx);
  } finally {
    rec.restore();
    if (prevUrl === undefined) delete process.env.PI_SYNC_URL;
    else process.env.PI_SYNC_URL = prevUrl;
    if (prevToken === undefined) delete process.env.PI_SYNC_TOKEN;
    else process.env.PI_SYNC_TOKEN = prevToken;
  }
});

test("provider_stream_event and message_update in the same turn never double-count text", async () => {
  const rec = interceptFetch();
  const prevUrl = process.env.PI_SYNC_URL;
  const prevToken = process.env.PI_SYNC_TOKEN;
  process.env.PI_SYNC_URL = "http://127.0.0.1:42991";
  process.env.PI_SYNC_TOKEN = "tok-test";
  try {
    const mock = createMockPi();
    extension(mock.api);
    const ctx = createCtx();
    await mock.handlers.get("session_start")?.({}, ctx);
    await mock.handlers.get("agent_start")?.({}, ctx);

    mock.handlers.get("provider_stream_event")?.({ data: { type: "text_delta", delta: "Uno " } }, ctx);
    await mock.handlers.get("message_update")?.({ assistantMessageEvent: { type: "text_delta", delta: "Uno " } }, ctx);
    mock.handlers.get("provider_stream_event")?.({ data: { type: "text_delta", delta: "dos" } }, ctx);
    await mock.handlers.get("message_update")?.({ assistantMessageEvent: { type: "text_delta", delta: "dos" } }, ctx);
    await wait(200);

    const partials = rec.calls
      .filter((c) => c.url.endsWith("/publish") && c.body.livePartial)
      .map((c) => (c.body.livePartial as { text: string }).text);
    assert.equal(partials.at(-1), "Uno dos");

    await mock.handlers.get("agent_end")?.({}, ctx);
    await mock.handlers.get("session_shutdown")?.({}, ctx);
  } finally {
    rec.restore();
    if (prevUrl === undefined) delete process.env.PI_SYNC_URL;
    else process.env.PI_SYNC_URL = prevUrl;
    if (prevToken === undefined) delete process.env.PI_SYNC_TOKEN;
    else process.env.PI_SYNC_TOKEN = prevToken;
  }
});
