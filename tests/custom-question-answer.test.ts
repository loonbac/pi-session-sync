import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import extension from "../src/extension/index.js";

function sendFrame(endpoint: string, frame: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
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
}

function createHarness() {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const pi = {
    on(event: string, handler: (e: unknown, c: unknown) => unknown) {
      handlers.set(event, handler);
    },
    events: {
      on() {
        return () => {};
      },
      emit() {}
    }
  };
  const published: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  const originalSyncUrl = process.env.PI_SYNC_URL;
  delete process.env.PI_SYNC_URL;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.body) published.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  const ui = {
    custom: <T>(
      factory: (tui: unknown, theme: unknown, keybindings: unknown, done: (result: T) => void) => unknown
    ): Promise<T> =>
      new Promise<T>((resolve) => {
        factory({}, {}, {}, resolve);
      })
  };

  extension(pi as never);
  const ctx = {
    cwd: "/tmp/project",
    model: { provider: "p", id: "m" },
    sessionManager: {
      getSessionId: () => "custom-q-session",
      getSessionName: () => "sesion-tui"
    },
    ui
  };

  return {
    handlers,
    ctx,
    published,
    restore: () => {
      globalThis.fetch = originalFetch;
      if (originalSyncUrl === undefined) delete process.env.PI_SYNC_URL;
      else process.env.PI_SYNC_URL = originalSyncUrl;
    }
  };
}

test("TUI ask_user_choice via ctx.ui.custom resolves from web POST /answer (option & custom)", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const endpoint = (h.published.find((p) => p.control)?.control as { endpoint: string })?.endpoint;
    assert.ok(endpoint, "control server started");

    // 1. Exact option match
    await h.handlers.get("tool_execution_start")?.(
      {
        toolName: "ask_user_choice",
        args: {
          question: "¿Apruebo el bump?",
          options: [
            { label: "Sí: commit + PR + merge", description: "Todo", value: "ship_all" },
            { label: "Todavía no", description: "Esperar", value: "hold" }
          ]
        }
      },
      h.ctx
    );

    const choicePromise = h.ctx.ui.custom(
      (_tui, _theme, _kb, _done) => ({}),
      { blocked: { kind: "question", message: "Choice awaiting input" } } as never
    );

    const ack = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "ans-1",
      command: "answer",
      text: "¿Apruebo el bump?: Sí: commit + PR + merge"
    });
    assert.equal(ack.ok, true);
    assert.deepEqual(await choicePromise, {
      value: "ship_all",
      label: "Sí: commit + PR + merge",
      index: 1
    });

    await h.handlers.get("tool_execution_end")?.({}, h.ctx);

    // 2. Closed choice (allowCustomResponse: false) rejects unknown free text
    await h.handlers.get("tool_execution_start")?.(
      {
        toolName: "ask_user_choice",
        args: {
          question: "Consent?",
          allowCustomResponse: false,
          options: [
            { label: "Approve", description: "Yes", value: "tok-yes" },
            { label: "Deny", description: "No", value: "tok-no" }
          ]
        }
      },
      h.ctx
    );

    const closedPromise = h.ctx.ui.custom(
      (_tui, _theme, _kb, _done) => ({}),
      { blocked: { kind: "question" } } as never
    );

    const rejected = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "ans-bad",
      command: "answer",
      text: "something else"
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error, "invalid_choice_answer");

    const accepted = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "ans-ok",
      command: "answer",
      text: "Approve"
    });
    assert.equal(accepted.ok, true);
    assert.deepEqual(await closedPromise, { value: "tok-yes", label: "Approve", index: 1 });
  } finally {
    await h.handlers.get("session_shutdown")?.({}, h.ctx);
    h.restore();
  }
});

test("TUI ask_user_question via ctx.ui.custom resolves multi-question answers from web POST /answer", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const endpoint = (h.published.find((p) => p.control)?.control as { endpoint: string })?.endpoint;
    assert.ok(endpoint);

    await h.handlers.get("tool_execution_start")?.(
      {
        toolName: "ask_user_question",
        args: {
          questions: [
            {
              question: "Modo de despliegue?",
              header: "Deploy",
              options: [
                { label: "Rápido", description: "Solo frontend", preview: "fast" },
                { label: "Completo", description: "Todo" }
              ]
            },
            {
              question: "Extras?",
              header: "Extras",
              multiSelect: true,
              options: [
                { label: "Logs", description: "Ver logs" },
                { label: "Health", description: "Checar health" }
              ]
            }
          ]
        }
      },
      h.ctx
    );

    const qPromise = h.ctx.ui.custom(
      (_tui, _theme, _kb, _done) => ({}),
      { blocked: { kind: "question", message: "Questionnaire awaiting input" } } as never
    );

    const ack = await sendFrame(endpoint, {
      version: 1,
      kind: "control",
      id: "q-1",
      command: "answer",
      text: "Modo de despliegue?: Rápido\nExtras?: Logs, Health"
    });
    assert.equal(ack.ok, true);
    assert.deepEqual(await qPromise, {
      cancelled: false,
      answers: [
        {
          questionIndex: 0,
          question: "Modo de despliegue?",
          kind: "option",
          answer: "Rápido",
          preview: "fast"
        },
        {
          questionIndex: 1,
          question: "Extras?",
          kind: "multi",
          answer: "Logs, Health",
          selected: ["Logs", "Health"]
        }
      ]
    });
  } finally {
    await h.handlers.get("session_shutdown")?.({}, h.ctx);
    h.restore();
  }
});
