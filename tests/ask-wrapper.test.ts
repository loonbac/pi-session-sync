import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import extension from "../src/extension/index.js";

// T7 completada en este repo (wrapper): la extensión registra sus propias
// ask_user_choice / ask_user_question con el mismo contrato que gentle-pi
// (si pi-session-sync carga después, estas definiciones ganan en el registro
// de tools; si carga antes, quedan las originales y nada se rompe). Cada
// pregunta se responde por la terminal (ctx.ui.select/input, como el
// fallback RPC del original) O por el teléfono (POST /answer → frame de
// control → esta ejecución se resuelve), lo primero que llegue.

interface ToolDef {
  name: string;
  parameters: Record<string, unknown>;
  execute: (id: string, params: Record<string, unknown>, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<{
    content: Array<{ type: string; text: string }>;
    details?: Record<string, unknown>;
  }>;
}

function makeHarness(over: { getAllTools?: () => unknown[]; onRegisterTool?: (tool: ToolDef) => void } = {}) {
  const tools = new Map<string, ToolDef>();
  const emitted: Array<[string, unknown]> = [];
  const published: Record<string, unknown>[] = [];
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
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
    },
    registerTool(tool: ToolDef) {
      tools.set(tool.name, tool);
      over.onRegisterTool?.(tool);
    },
    ...(over.getAllTools ? { getAllTools: over.getAllTools } : {})
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    published.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  extension(pi as never);
  const ctxBase = {
    cwd: "/tmp",
    mode: "tui",
    hasUI: true,
    model: { provider: "p", id: "m" },
    sessionManager: { getSessionId: () => "ask-wrapper-session", getSessionName: () => "sesion-ask" }
  };
  const startSession = async (extra: Record<string, unknown> = {}) => {
    await handlers.get("session_start")?.({}, { ...ctxBase, ...extra });
    const withControl = published.find((p) => (p.control as { endpoint?: string })?.endpoint);
    return (withControl?.control as { endpoint: string }).endpoint;
  };
  const sendAnswerFrame = (endpoint: string, text: string) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const client = net.createConnection(endpoint, () => {
        client.write(
          `${JSON.stringify({ version: 1, kind: "control", id: "w-1", command: "answer", text })}\n`
        );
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
  return {
    tools,
    emitted,
    published,
    handlers,
    startSession,
    sendAnswerFrame,
    restore: () => {
      globalThis.fetch = originalFetch;
    }
  };
}

const CHOICE_PARAMS = {
  question: "¿Seguir con el plan?",
  options: [
    { label: "Sí", description: "sigue", value: "yes-token" },
    { label: "No", description: "para", value: "no-token" }
  ]
};

test("registra ask_user_choice y ask_user_question con sus schemas (en session_start, solo si no existen)", async () => {
  const h = makeHarness();
  try {
    assert.equal(h.tools.has("ask_user_choice"), false, "al cargar no registra: Pi rechaza duplicados y la otra extensión ni cargaría");
    await h.startSession();
    const choice = h.tools.get("ask_user_choice");
    const question = h.tools.get("ask_user_question");
    assert.ok(choice, "ask_user_choice registrada");
    assert.ok(question, "ask_user_question registrada");
    const choiceProps = (choice.parameters.properties ?? {}) as Record<string, unknown>;
    assert.ok("question" in choiceProps && "options" in choiceProps);
    const questionProps = (question.parameters.properties ?? {}) as Record<string, unknown>;
    assert.ok("questions" in questionProps);
  } finally {
    h.restore();
  }
});

test("choice por terminal: select resuelve y el resultado replica el formato original", async () => {
  const h = makeHarness();
  try {
    await h.startSession();
    const tool = h.tools.get("ask_user_choice")!;
    const ctx = {
      ui: {
        select: async () => "Sí",
        input: async () => undefined
      }
    };
    const result = await tool.execute("t1", CHOICE_PARAMS, undefined, undefined, ctx);
    assert.match(result.content[0].text, /User selected: 1\. Sí \(value: yes-token\)/);
    const blocked = h.emitted.filter(([ch]) => ch.includes("blocked"));
    assert.deepEqual(
      blocked.map(([, data]) => (data as { active: boolean }).active),
      [true, false]
    );
  } finally {
    h.restore();
  }
});

test("choice por terminal: respuesta libre vía input", async () => {
  const h = makeHarness();
  try {
    await h.startSession();
    const tool = h.tools.get("ask_user_choice")!;
    const ctx = {
      ui: {
        select: async () => "Type your answer",
        input: async () => "en mis palabras"
      }
    };
    const result = await tool.execute("t2", CHOICE_PARAMS, undefined, undefined, ctx);
    assert.equal(result.content[0].text, "User responded: en mis palabras");
  } finally {
    h.restore();
  }
});

test("choice: el teléfono gana la carrera cuando la terminal no responde", async () => {
  const h = makeHarness();
  try {
    const endpoint = await h.startSession();
    const tool = h.tools.get("ask_user_choice")!;
    const ctx = {
      ui: {
        select: () => new Promise<string | undefined>(() => {}),
        input: async () => undefined
      }
    };
    const pending = tool.execute("t3", CHOICE_PARAMS, undefined, undefined, ctx);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reply = await h.sendAnswerFrame(endpoint, "¿Seguir con el plan?: Sí");
    assert.equal(reply.ok, true);
    const result = await pending;
    assert.match(result.content[0].text, /User selected: 1\. Sí \(value: yes-token\)/);
  } finally {
    h.restore();
  }
});

test("choice: cancelar en terminal devuelve el texto de cancelación original", async () => {
  const h = makeHarness();
  try {
    await h.startSession();
    const tool = h.tools.get("ask_user_choice")!;
    const ctx = { ui: { select: async () => undefined, input: async () => undefined } };
    const result = await tool.execute("t4", CHOICE_PARAMS, undefined, undefined, ctx);
    assert.equal(result.content[0].text, "User cancelled the choice");
  } finally {
    h.restore();
  }
});

test("question por terminal: una pregunta de opción única replica answersText", async () => {
  const h = makeHarness();
  try {
    await h.startSession();
    const tool = h.tools.get("ask_user_question")!;
    const ctx = {
      ui: {
        select: async () => "Azul",
        input: async () => undefined
      }
    };
    const result = await tool.execute(
      "t5",
      {
        questions: [
          {
            question: "¿Color?",
            header: "Color",
            options: [
              { label: "Azul", description: "" },
              { label: "Rojo", description: "" }
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    );
    assert.match(result.content[0].text, /1\. ¿Color\? — Azul/);
    const details = result.details as { answers?: Array<{ kind: string; answer: string | null }> };
    assert.equal(details.answers?.[0]?.kind, "option");
    assert.equal(details.answers?.[0]?.answer, "Azul");
  } finally {
    h.restore();
  }
});

test("question: el teléfono gana la carrera y su línea se convierte en respuesta", async () => {
  const h = makeHarness();
  try {
    const endpoint = await h.startSession();
    const tool = h.tools.get("ask_user_question")!;
    const ctx = {
      ui: {
        select: () => new Promise<string | undefined>(() => {}),
        input: async () => undefined
      }
    };
    const pending = tool.execute(
      "t6",
      {
        questions: [
          {
            question: "¿Color?",
            header: "Color",
            options: [
              { label: "Azul", description: "" },
              { label: "Rojo", description: "" }
            ]
          }
        ]
      },
      undefined,
      undefined,
      ctx
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await h.sendAnswerFrame(endpoint, "¿Color?: Azul");
    const result = await pending;
    assert.match(result.content[0].text, /Azul/);
  } finally {
    h.restore();
  }
});

test("sin UI ni control, choice no está disponible (paridad con el original)", async () => {
  const h = makeHarness();
  try {
    await h.startSession();
    await h.handlers.get("session_shutdown")?.({}, {});
    const tool = h.tools.get("ask_user_choice")!;
    await assert.rejects(
      tool.execute("t7", CHOICE_PARAMS, undefined, undefined, { ui: {} }),
      /unavailable/
    );
    const qtool = h.tools.get("ask_user_question")!;
    const result = await qtool.execute(
      "t8",
      {
        questions: [
          {
            question: "¿Color?",
            header: "Color",
            options: [
              { label: "Azul", description: "" },
              { label: "Rojo", description: "" }
            ]
          }
        ]
      },
      undefined,
      undefined,
      { ui: {} }
    );
    assert.match(result.content[0].text, /unavailable outside the interactive TUI/);
  } finally {
    h.restore();
  }
});

test("con gentle-pi presente no registra nada ni lo desplaza: askWrapper=false y sus tools quedan intactas", async () => {
  let winner = "gentle-pi";
  const h = makeHarness({
    onRegisterTool: (tool) => {
      if (tool.name === "ask_user_choice") winner = "ours";
    },
    getAllTools: () => [
      {
        name: "ask_user_choice",
        sourceInfo: {
          path:
            winner === "ours"
              ? "/home/loonbac/Proyectos/pi-session-sync/src/extension/index.ts"
              : "/home/loonbac/.pi/agent/npm/node_modules/gentle-pi/extensions/ask-user-choice.ts",
          source: "extension"
        }
      }
    ]
  });
  try {
    await h.startSession();
    assert.equal(h.tools.has("ask_user_choice"), false, "no se registró el wrapper sobre las de gentle-pi");
    const withFlag = h.published.find((p) => "askWrapper" in p);
    assert.equal(withFlag?.askWrapper, false);
  } finally {
    h.restore();
  }
});

test("sin ask_user_choice vigente, session_start registra el wrapper y askWrapper pasa a true", async () => {
  let winner = "none";
  const h = makeHarness({
    onRegisterTool: (tool) => {
      if (tool.name === "ask_user_choice") winner = "ours";
    },
    getAllTools: () =>
      winner === "ours"
        ? [
            {
              name: "ask_user_choice",
              sourceInfo: {
                path: "/home/loonbac/Proyectos/pi-session-sync/src/extension/index.ts",
                source: "extension"
              }
            }
          ]
        : []
  });
  try {
    await h.startSession();
    assert.equal(h.tools.has("ask_user_choice"), true);
    const withFlag = h.published.find((p) => "askWrapper" in p);
    assert.equal(withFlag?.askWrapper, true);
  } finally {
    h.restore();
  }
});

test("si getAllTools falla al inicio, el diagnóstico y el catálogo se resuelven en publishes posteriores", async () => {
  let calls = 0;
  const h = makeHarness({
    getAllTools: () => {
      calls += 1;
      if (calls <= 1) throw new Error("runtime not bound yet");
      return [
        {
          name: "ask_user_choice",
          sourceInfo: {
            path: "/home/loonbac/.pi/agent/npm/node_modules/gentle-pi/extensions/ask-user-choice.ts",
            source: "extension"
          }
        }
      ];
    }
  });
  try {
    await h.startSession();
    const first = h.published.find((p) => "askWrapper" in p);
    assert.equal(first?.askWrapper, false, "el reintento en el primer publish ya resuelve el diagnóstico");
    await h.handlers.get("agent_start")?.(
      {},
      { scopedModels: [{ model: { provider: "p", id: "m9" } }] }
    );
    const withModels = h.published.find((p) => Array.isArray(p.models));
    assert.deepEqual(withModels?.models, [{ provider: "p", id: "m9" }]);
  } finally {
    h.restore();
  }
});

test("publica askWrapper cuando la definición vigente de ask_user_choice es la de esta extensión", async () => {
  const h = makeHarness({
    getAllTools: () => [
      {
        name: "ask_user_choice",
        sourceInfo: { path: "/home/loonbac/Proyectos/pi-session-sync/src/extension/index.ts", source: "extension" }
      }
    ]
  });
  try {
    await h.startSession();
    const withFlag = h.published.find((p) => "askWrapper" in p);
    assert.equal(withFlag?.askWrapper, true);
  } finally {
    h.restore();
  }
});
