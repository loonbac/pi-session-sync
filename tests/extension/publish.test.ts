import test from "node:test";
import assert from "node:assert/strict";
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

function createCtx(over: Record<string, unknown> = {}) {
  return {
    cwd: "/home/loonbac/Proyectos/pi-custom",
    model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
    sessionManager: {
      getSessionId: () => "session-123",
      getSessionName: () => "pi-custom"
    },
    isIdle: () => true,
    ...over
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

function publishes(recorder: Recorder) {
  return recorder.calls.filter((call) => call.url.endsWith("/publish"));
}

function retires(recorder: Recorder) {
  return recorder.calls.filter((call) => call.url.endsWith("/retire"));
}

test("session start publishes who and where this session is", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    await pi.handlers.get("session_start")!({}, createCtx());
    const published = publishes(recorder);
    assert.equal(published.length, 1);
    assert.equal(published[0].body.sessionId, "session-123");
    assert.equal(published[0].body.name, "pi-custom");
    assert.equal(published[0].body.cwd, "/home/loonbac/Proyectos/pi-custom");
    assert.equal(published[0].body.model, "deepseek-v4.1-flash");
    assert.equal(typeof published[0].body.startedAt, "number");
  } finally {
    recorder.restore();
  }
});

test("shutdown retires only this session, never clears the others", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("session_shutdown")!({}, ctx);

    const retired = retires(recorder);
    assert.equal(retired.length, 1);
    assert.equal(retired[0].body.sessionId, "session-123");
    assert.equal(
      recorder.calls.some((call) => call.url.endsWith("/clear")),
      false,
      "cerrar una sesión no borra la presencia de las demás"
    );
  } finally {
    recorder.restore();
  }
});

test("a blocked session publishes what it is waiting on, and clears it when unblocked", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.approvals.length, 0);

    pi.emit("gentle-pi:ask-user-question:blocked", { active: true });
    // Publish is async (token file read, then fetch): poll for the effect
    // instead of assuming it lands within one tick.
    let blocked = publishes(recorder).at(-1)!.body;
    for (let i = 0; i < 50 && blocked.approvals.length !== 1; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      blocked = publishes(recorder).at(-1)!.body;
    }
    assert.equal(blocked.approvals.length, 1);
    assert.equal(blocked.approvals[0].kind, "question");

    pi.emit("gentle-pi:ask-user-question:blocked", { active: false });
    let cleared = publishes(recorder).at(-1)!.body;
    for (let i = 0; i < 50 && cleared.approvals.length !== 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      cleared = publishes(recorder).at(-1)!.body;
    }
    assert.equal(cleared.approvals.length, 0);
  } finally {
    recorder.restore();
  }
});

test("agent activity updates what the PWA shows without republishing the identity", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("agent_start")!({}, ctx);

    const last = publishes(recorder).at(-1)!.body;
    assert.equal(last.activity, "thinking");
    assert.equal(last.sessionId, "session-123");
    assert.ok((last.lastPromptAtMs as number) > 0, "el prompt mueve el sello de primer plano");

    await pi.handlers.get("agent_end")!({}, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "idle");
  } finally {
    recorder.restore();
  }
});
