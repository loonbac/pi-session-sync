import test from "node:test";
import assert from "node:assert/strict";
import extension from "../src/extension/index.js";

// Declaración de auto-respuesta: solo cuando el agente declara explícitamente
// reversible + recommendedOption (y la opción existe), la aprobación publicada
// lleva autoAnswerRecommendedOptions alineado con questions[]. Nunca con
// allowCustomResponse=false.

interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

function createHarness() {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const eventHandlers = new Map<string, Array<(data: unknown) => void>>();
  const published: Record<string, unknown>[] = [];
  const tools = new Map<string, ToolDef>();
  const originalFetch = globalThis.fetch;
  const originalSyncUrl = process.env.PI_SYNC_URL;
  delete process.env.PI_SYNC_URL;

  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.body) {
      const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (parsed.app === "pi-session-sync") published.push(parsed);
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  const pi = {
    on(event: string, handler: (e: unknown, c: unknown) => unknown) {
      handlers.set(event, handler);
    },
    registerTool(tool: ToolDef) {
      tools.set(tool.name, tool);
    },
    events: {
      on(channel: string, handler: (data: unknown) => void) {
        const list = eventHandlers.get(channel) ?? [];
        list.push(handler);
        eventHandlers.set(channel, list);
        return () => {};
      },
      emit(channel: string, data: unknown) {
        for (const handler of eventHandlers.get(channel) ?? []) handler(data);
      }
    }
  };

  extension(pi as never);

  const ctx = {
    cwd: "/tmp/project",
    hasUI: true,
    mode: "tui",
    model: { provider: "p", id: "m" },
    sessionManager: {
      getSessionId: () => "autoanswer-declaration-session",
      getSessionName: () => "sesion-declaracion"
    }
  };

  const latestApproval = (): Record<string, unknown> | undefined => {
    const latest = published.at(-1) as { approvals?: Array<Record<string, unknown>> } | undefined;
    return latest?.approvals?.[0];
  };

  const publishApproval = async (
    channel: string,
    toolName: "ask_user_choice" | "ask_user_question",
    args: Record<string, unknown>
  ): Promise<Record<string, unknown> | undefined> => {
    await handlers.get("tool_execution_start")?.({ toolName, args }, ctx);
    await Promise.resolve();
    pi.events.emit(channel, { active: true });
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const approval = latestApproval();
    await handlers.get("tool_execution_end")?.({}, ctx);
    return approval;
  };

  return {
    handlers,
    tools,
    ctx,
    published,
    publishApproval,
    restore: () => {
      globalThis.fetch = originalFetch;
      if (originalSyncUrl === undefined) delete process.env.PI_SYNC_URL;
      else process.env.PI_SYNC_URL = originalSyncUrl;
    }
  };
}

const CHOICE_CHANNEL = "gentle-pi:ask-user-choice:blocked";
const QUESTION_CHANNEL = "gentle-pi:ask-user-question:blocked";

test("ask_user_choice: reversible + recommendedOption válidos viajan a autoAnswerRecommendedOptions", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const approval = await h.publishApproval(CHOICE_CHANNEL, "ask_user_choice", {
      question: "¿Seguir con el plan?",
      reversible: true,
      recommendedOption: "Sí",
      options: [
        { label: "Sí", description: "sigue", value: "yes-token" },
        { label: "No", description: "para", value: "no-token" }
      ]
    });
    assert.ok(approval, "la aprobación se publicó");
    assert.deepEqual(approval.autoAnswerRecommendedOptions, ["Sí"]);
    assert.deepEqual(approval.questions, [
      { q: "¿Seguir con el plan?", type: "radio", options: ["Sí", "No"] }
    ]);
  } finally {
    h.restore();
  }
});

test("ask_user_choice: sin declaración, el campo autoAnswerRecommendedOptions no aparece", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const approval = await h.publishApproval(CHOICE_CHANNEL, "ask_user_choice", {
      question: "¿Seguir con el plan?",
      options: [
        { label: "Sí", description: "sigue", value: "yes-token" },
        { label: "No", description: "para", value: "no-token" }
      ]
    });
    assert.ok(approval);
    assert.equal("autoAnswerRecommendedOptions" in approval, false);
  } finally {
    h.restore();
  }
});

test("ask_user_choice: allowCustomResponse=false nunca lleva autoAnswerRecommendedOptions", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const approval = await h.publishApproval(CHOICE_CHANNEL, "ask_user_choice", {
      question: "Consent?",
      allowCustomResponse: false,
      reversible: true,
      recommendedOption: "Approve",
      options: [
        { label: "Approve", description: "Yes", value: "tok-yes" },
        { label: "Deny", description: "No", value: "tok-no" }
      ]
    });
    assert.ok(approval);
    assert.equal("autoAnswerRecommendedOptions" in approval, false);
    assert.equal(approval.allowCustomResponse, false);
  } finally {
    h.restore();
  }
});

test("ask_user_choice: recommendedOption inexistente no declara autoAnswer", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const approval = await h.publishApproval(CHOICE_CHANNEL, "ask_user_choice", {
      question: "¿Seguir?",
      reversible: true,
      recommendedOption: "Quizá",
      options: [
        { label: "Sí", description: "sigue", value: "yes-token" },
        { label: "No", description: "para", value: "no-token" }
      ]
    });
    assert.ok(approval);
    assert.equal("autoAnswerRecommendedOptions" in approval, false);
  } finally {
    h.restore();
  }
});

test("ask_user_question: todas las preguntas declaradas y válidas llevan recomendaciones alineadas", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const approval = await h.publishApproval(QUESTION_CHANNEL, "ask_user_question", {
      questions: [
        {
          question: "¿Modo?",
          header: "Modo",
          reversible: true,
          recommendedOption: "Rápido",
          options: [
            { label: "Rápido", description: "Solo frontend" },
            { label: "Completo", description: "Todo" }
          ]
        },
        {
          question: "¿Extras?",
          header: "Extras",
          multiSelect: true,
          reversible: true,
          recommendedOption: "Logs",
          options: [
            { label: "Logs", description: "Ver logs" },
            { label: "Health", description: "Checar health" }
          ]
        }
      ]
    });
    assert.ok(approval);
    assert.deepEqual(approval.autoAnswerRecommendedOptions, ["Rápido", "Logs"]);
    assert.equal((approval.questions as unknown[]).length, 2);
  } finally {
    h.restore();
  }
});

test("ask_user_question: si una pregunta carece de declaración, no hay autoAnswer", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const approval = await h.publishApproval(QUESTION_CHANNEL, "ask_user_question", {
      questions: [
        {
          question: "¿Modo?",
          header: "Modo",
          reversible: true,
          recommendedOption: "Rápido",
          options: [
            { label: "Rápido", description: "Solo frontend" },
            { label: "Completo", description: "Todo" }
          ]
        },
        {
          question: "¿Extras?",
          header: "Extras",
          options: [
            { label: "Logs", description: "Ver logs" },
            { label: "Health", description: "Checar health" }
          ]
        }
      ]
    });
    assert.ok(approval);
    assert.equal("autoAnswerRecommendedOptions" in approval, false);
  } finally {
    h.restore();
  }
});

test("schemas de ask_user_* exponen reversible y recommendedOption con la guía de seguridad", async () => {
  const h = createHarness();
  try {
    await h.handlers.get("session_start")?.({}, h.ctx);
    const choice = h.tools.get("ask_user_choice");
    const question = h.tools.get("ask_user_question");
    assert.ok(choice, "ask_user_choice registrada");
    assert.ok(question, "ask_user_question registrada");

    const choiceProps = choice.parameters.properties as Record<string, { description?: string }>;
    assert.ok(choiceProps.reversible, "ask_user_choice.reversible existe");
    assert.ok(choiceProps.recommendedOption, "ask_user_choice.recommendedOption existe");
    assert.match(choiceProps.reversible.description ?? "", /reversible/i);
    assert.match(choiceProps.reversible.description ?? "", /destructive|token|consent/i);

    const questionProps = question.parameters.properties as {
      questions?: { items?: { properties?: Record<string, { description?: string }> } };
    };
    const itemProps = questionProps.questions?.items?.properties ?? {};
    assert.ok(itemProps.reversible, "ask_user_question item.reversible existe");
    assert.ok(itemProps.recommendedOption, "ask_user_question item.recommendedOption existe");
    assert.match(itemProps.reversible.description ?? "", /reversible/i);
  } finally {
    h.restore();
  }
});
