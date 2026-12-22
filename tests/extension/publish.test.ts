import test from "node:test";
import assert from "node:assert/strict";
import extension, { extractTextDelta } from "../../src/extension/index.js";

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

test("una sesión recién arrancada y ociosa no se queda diciendo que arranca", async () => {
  // «starting» describe el arranque, no lo que publica una sesión ya de pie:
  // publicado para siempre, el cliente pinta el indicador de trabajo sin fin.
  const pi = createMockPi();
  extension(pi.api);
  const recorder = interceptFetch();
  try {
    await pi.handlers.get("session_start")!({}, createCtx());
    const published = publishes(recorder);
    const last = published[published.length - 1];
    assert.equal(last.body.activity, "idle", "una sesión sin turno en curso está inactiva");
  } finally {
    recorder.restore();
  }
});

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

test("provider_stream_event enqueues without blocking and accumulates live text debounced (~250ms)", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("agent_start")!({}, ctx);

    const streamHandler = pi.handlers.get("provider_stream_event");
    assert.ok(streamHandler, "extension must register provider_stream_event handler");

    // Emit stream event with Anthropic content_block_delta format
    const beforeCall = Date.now();
    const result1 = streamHandler(
      {
        type: "provider_stream_event",
        provider: "anthropic",
        api: "anthropic-messages",
        model: "claude-3-7-sonnet",
        data: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Hola " }
        }
      },
      ctx
    );
    // Handler must never block or return a pending promise that blocks the caller
    assert.ok(Date.now() - beforeCall < 50, "handler must be non-blocking and return immediately");

    // Emit second chunk
    streamHandler(
      {
        type: "provider_stream_event",
        provider: "anthropic",
        api: "anthropic-messages",
        model: "claude-3-7-sonnet",
        data: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "mundo" }
        }
      },
      ctx
    );

    // Immediately after emission, debounced publish has not happened yet
    let latest = publishes(recorder).at(-1)!.body;
    assert.equal((latest.livePartial as any)?.text, undefined, "live partial should be debounced, not published synchronously");

    // Wait for the debounce (~250ms) to trigger publish
    await new Promise((resolve) => setTimeout(resolve, 350));

    latest = publishes(recorder).at(-1)!.body;
    assert.ok(latest.livePartial, "debounced publish must include livePartial");
    assert.equal((latest.livePartial as any).text, "Hola mundo");
    assert.ok(typeof (latest.livePartial as any).updatedAtMs === "number");
    assert.ok((latest.livePartial as any).updatedAtMs > 0);
  } finally {
    recorder.restore();
  }
});

test("provider_stream_event supports OpenAI format and ignores thinking deltas", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("agent_start")!({}, ctx);

    const streamHandler = pi.handlers.get("provider_stream_event")!;

    // Thinking delta should be ignored
    streamHandler(
      {
        type: "provider_stream_event",
        provider: "anthropic",
        api: "anthropic-messages",
        model: "claude-3-7-sonnet",
        data: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "pensando..." }
        }
      },
      ctx
    );

    // OpenAI format chunk
    streamHandler(
      {
        type: "provider_stream_event",
        provider: "openai",
        api: "openai-completions",
        model: "gpt-4o",
        data: {
          choices: [{ delta: { content: "Respuesta clara" } }]
        }
      },
      ctx
    );

    await new Promise((resolve) => setTimeout(resolve, 350));

    const latest = publishes(recorder).at(-1)!.body;
    assert.ok(latest.livePartial);
    assert.equal((latest.livePartial as any).text, "Respuesta clara");
  } finally {
    recorder.restore();
  }
});

test("a new agent_start resets the accumulated live text", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("agent_start")!({}, ctx);

    const streamHandler = pi.handlers.get("provider_stream_event")!;
    streamHandler(
      {
        data: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Turno uno" }
        }
      },
      ctx
    );
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal((publishes(recorder).at(-1)!.body.livePartial as any)?.text, "Turno uno");

    await pi.handlers.get("agent_end")!({}, ctx);

    // After agent_end, livePartial is cleared so completed messages never stream
    const afterEnd = publishes(recorder).at(-1)!.body;
    assert.equal(afterEnd.activity, "idle");
    assert.equal(afterEnd.livePartial, undefined, "agent_end must clear livePartial");

    // Second turn
    await pi.handlers.get("agent_start")!({}, ctx);
    streamHandler(
      {
        data: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Turno dos" }
        }
      },
      ctx
    );
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal((publishes(recorder).at(-1)!.body.livePartial as any)?.text, "Turno dos");
  } finally {
    recorder.restore();
  }
});

test("PRESERVE: regular activity changes still publish cleanly without livePartial when stream has not started", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("agent_start")!({}, ctx);
    await pi.handlers.get("tool_execution_start")!({ toolName: "read" }, ctx);

    const latest = publishes(recorder).at(-1)!.body;
    assert.equal(latest.activity, "tooling");
    assert.equal(latest.livePartial, undefined);
  } finally {
    recorder.restore();
  }
});

test("extractTextDelta ignores tool-call argument JSON and event types hinting function/tool/call/input_json/arguments", () => {
  const toolCallEvents = [
    { type: "response.function_call_arguments.delta", delta: '{"mode":"readable","urls":["https://example.com"]}' },
    { type: "tool_call_delta", delta: '{"query":"pi"}' },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"urls":["https://example.com"]}' } },
    { type: "function_call", delta: '{"path":"/tmp"}' },
    { type: "tool_use", delta: '{"action":"view"}' },
    { type: "arguments_delta", delta: '{"arg":"val"}' },
    { type: "call_delta", delta: '{"id":"call_1"}' },
    { type: "toolCall", delta: '{"mode":"readable"}' },
    { type: "content_block_delta", delta: { type: "tool_call_delta", text: '{"x":1}' } }
  ];

  for (const event of toolCallEvents) {
    const extracted = extractTextDelta(event);
    assert.equal(extracted, null, `expected null for ${JSON.stringify(event)}, got ${extracted}`);
  }
});

test("extractTextDelta drops raw string deltas that are tool argument JSON", () => {
  assert.equal(
    extractTextDelta('{"mode":"readable","urls":["https://github.com/loonbac/Ressy-Bot-Py"]}'),
    null,
    "el JSON de argumentos crudo nunca entra al vivo"
  );
  assert.equal(
    extractTextDelta('{"function":"fetch","arguments":{"url":"https://x"}}'),
    null,
    "envoltorio function/arguments tampoco"
  );
  assert.equal(extractTextDelta("hola mundo en vivo"), "hola mundo en vivo", "el texto plano sí pasa");
  assert.equal(
    extractTextDelta('{"clave":"valor"}'),
    '{"clave":"valor"}',
    "un JSON sin pinta de herramienta se conserva como texto"
  );
});

test("extractTextDelta retains generic text_delta fallback and allows text containing tool/call words", () => {
  // Generic text_delta with delta string
  assert.equal(extractTextDelta({ type: "text_delta", delta: "fragmento de texto" }), "fragmento de texto");
  // Generic text_delta with text string
  assert.equal(extractTextDelta({ type: "text_delta", text: "texto directo" }), "texto directo");
  // Text containing words that would match ignored types in text content, but event type is text_delta
  assert.equal(
    extractTextDelta({ type: "text_delta", delta: "we must call the tool function now" }),
    "we must call the tool function now"
  );
  // Anthropic text_delta containing tool words
  assert.equal(
    extractTextDelta({
      type: "content_block_delta",
      delta: { type: "text_delta", text: "calling function or tool" }
    }),
    "calling function or tool"
  );
});

test("a blocked session captures question arguments from tool_execution_start and publishes structured questions", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);

    // Tool execution start carries question and options
    await pi.handlers.get("tool_execution_start")!(
      {
        toolName: "ask_user_choice",
        args: {
          question: "¿Cómo procedemos con el diseño?",
          options: [
            { label: "Opción A", description: "Look minimalista" },
            { label: "Opción B", description: "Look detallado" }
          ]
        }
      },
      ctx
    );

    pi.emit("gentle-pi:ask-user-choice:blocked", { active: true });

    let blocked = publishes(recorder).at(-1)!.body;
    for (let i = 0; i < 50 && (!blocked.approvals || blocked.approvals.length !== 1); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      blocked = publishes(recorder).at(-1)!.body;
    }

    assert.equal(blocked.approvals.length, 1);
    const app = blocked.approvals[0] as any;
    assert.equal(app.kind, "choice");
    assert.match(app.summary, /¿Cómo procedemos con el diseño\?/);
    assert.ok(Array.isArray(app.questions), "debe incluir questions");
    assert.equal(app.questions.length, 1);
    assert.equal(app.questions[0].q, "¿Cómo procedemos con el diseño?");
    assert.equal(app.questions[0].type, "radio");
    assert.deepEqual(app.questions[0].options, ["Opción A", "Opción B"]);

    // When tool execution ends, question data clears
    await pi.handlers.get("tool_execution_end")!({ isError: false }, ctx);
    pi.emit("gentle-pi:ask-user-choice:blocked", { active: false });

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


test("ctx.ui.confirm publishes a confirm approval and resolves from the web answer", async () => {
  const net = await import("node:net");
  const pi = createMockPi();
  extension(pi.api);
  const recorder = interceptFetch();
  try {
    let aborted = false;
    const ui = {
      confirm: (_title: string, _message?: string, options?: { signal?: AbortSignal }) =>
        new Promise<boolean>((resolve) => {
          options?.signal?.addEventListener("abort", () => {
            aborted = true;
            resolve(false);
          });
        })
    };
    const ctx = createCtx({ ui });
    await pi.handlers.get("session_start")!({}, ctx);
    const lastPublish = publishes(recorder).at(-1);
    const endpoint = (lastPublish?.body.control as { endpoint?: string } | undefined)?.endpoint;
    assert.ok(endpoint, "la sesión publica su socket de control");

    const pending = ui.confirm("Allow delivery action?", "git push origin main");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const withApproval = publishes(recorder).find((call) =>
      Array.isArray((call.body.approvals as unknown[]) ?? []) &&
      (call.body.approvals as Array<{ kind?: string }>).some((a) => a.kind === "confirm")
    );
    assert.ok(withApproval, "la confirmación se publica como aprobación kind=confirm");
    const approval = (withApproval.body.approvals as Array<{ kind: string; summary: string; message?: string }>).find((a) => a.kind === "confirm");
    assert.equal(approval?.summary, "Allow delivery action?");
    assert.equal(approval?.message, "git push origin main");

    const frame = { version: 1, kind: "control", id: "a1", command: "answer", text: "Yes" };
    await new Promise<void>((resolve, reject) => {
      const client = net.createConnection(endpoint, () => client.write(`${JSON.stringify(frame)}\n`));
      client.on("data", () => { client.end(); resolve(); });
      client.once("error", reject);
    });
    assert.equal(await pending, true, "Yes desde la web concede el permiso");
    assert.equal(aborted, true, "el prompt de la terminal se cierra al responder la web");
  } finally {
    recorder.restore();
  }
});

test("tool_execution_end mid-turn never emits idle or error before agent_end", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("agent_start")!({}, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "thinking");

    // Two parallel tools start: one read, one edit.
    await pi.handlers.get("tool_execution_start")!({ toolName: "read" }, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "tooling");
    await pi.handlers.get("tool_execution_start")!({ toolName: "edit" }, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "editing");

    // First tool ends (with isError: true) while sibling is still running.
    await pi.handlers.get("tool_execution_end")!({ isError: true }, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "editing", "herramienta paralela sigue corriendo");

    // Second tool ends while agent turn is still active: must return to thinking, not idle.
    await pi.handlers.get("tool_execution_end")!({ isError: false }, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "thinking", "sigue pensando hasta agent_end");

    // Only agent_end publishes idle (which triggers the single done notification).
    await pi.handlers.get("agent_end")!({}, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "idle");
  } finally {
    recorder.restore();
  }
});

test("tool_execution_end outside an active turn still reports error or idle", async () => {
  const pi = createMockPi();
  extension(pi.api as never);
  const recorder = interceptFetch();
  try {
    const ctx = createCtx();
    await pi.handlers.get("session_start")!({}, ctx);
    await pi.handlers.get("tool_execution_start")!({ toolName: "bash" }, ctx);
    await pi.handlers.get("tool_execution_end")!({ isError: true }, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "error");
    await pi.handlers.get("tool_execution_start")!({ toolName: "bash" }, ctx);
    await pi.handlers.get("tool_execution_end")!({ isError: false }, ctx);
    assert.equal(publishes(recorder).at(-1)!.body.activity, "idle");
  } finally {
    recorder.restore();
  }
});
