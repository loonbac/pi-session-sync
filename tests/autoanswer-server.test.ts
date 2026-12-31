import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

const TOKEN = "device-token-autoanswer";
const auth = { Authorization: `Bearer ${TOKEN}` };

interface MockControl {
  dir: string;
  sockPath: string;
  frames: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

async function createMockControl(): Promise<MockControl> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-autoanswer-"));
  const sockPath = path.join(dir, "control.sock");
  const frames: Array<Record<string, unknown>> = [];
  const mock = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\n")) return;
      const frame = JSON.parse(buffer.split("\n")[0]) as Record<string, unknown>;
      frames.push(frame);
      socket.write(`${JSON.stringify({ version: 1, kind: "control-result", id: frame.id, ok: true })}\n`);
    });
  });
  await new Promise<void>((resolve) => mock.listen(sockPath, resolve));
  return {
    dir,
    sockPath,
    frames,
    close: async () => {
      await new Promise<void>((resolve) => mock.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function withServer(
  options: { autoAnswerReversible?: boolean },
  run: (base: string) => Promise<void>
): Promise<void> {
  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const server: Server = createSyncServer({
    registry,
    token: TOKEN,
    subagentCount: () => 0,
    ...(options.autoAnswerReversible === undefined
      ? {}
      : { autoAnswerReversible: options.autoAnswerReversible })
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(base);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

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

async function publish(base: string, payload: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${base}/publish`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify(payload)
  });
  assert.equal(res.status, 204);
}

async function waitFor(predicate: () => boolean, timeoutMs = 800): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const declaredChoiceApproval = (over: Record<string, unknown> = {}) => ({
  id: "ap-1",
  kind: "choice",
  summary: "¿Seguir con el plan?",
  askedAt: 1_700_000_001,
  questions: [{ q: "¿Seguir con el plan?", type: "radio", options: ["Sí", "No"] }],
  autoAnswerRecommendedOptions: ["Sí"],
  ...over
});

test("GET /autoanswers exige token como el resto de la API", async () => {
  await withServer({}, async (base) => {
    const denied = await fetch(`${base}/autoanswers`);
    assert.equal(denied.status, 401);
    const ok = await fetch(`${base}/autoanswers`, { headers: auth });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), []);
  });
});

test("publish con aprobación reversible declarada: entrega respuesta sintetizada, audita y expone /autoanswers", async () => {
  const control = await createMockControl();
  try {
    await withServer({}, async (base) => {
      await publish(
        base,
        session({
          sessionId: "s1",
          control: { endpoint: control.sockPath },
          approvals: [declaredChoiceApproval()]
        })
      );
      await waitFor(() => control.frames.length > 0);
      assert.equal(control.frames.length, 1, "una sola respuesta entregada");
      assert.equal(control.frames[0].command, "answer");
      assert.equal(control.frames[0].text, "¿Seguir con el plan?: Sí");

      let entries: Array<Record<string, unknown>> = [];
      await waitFor(() => entries.length > 0);
      for (let i = 0; i < 40 && entries.length === 0; i++) {
        const res = await fetch(`${base}/autoanswers`, { headers: auth });
        entries = (await res.json()) as Array<Record<string, unknown>>;
        if (entries.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(entries.length, 1);
      assert.equal(entries[0].sessionId, "s1");
      assert.equal(entries[0].approvalId, "ap-1");
      assert.equal(entries[0].summary, "¿Seguir con el plan?");
      assert.equal(entries[0].chosenText, "¿Seguir con el plan?: Sí");
      assert.equal(typeof entries[0].at, "number");

      // Re-publicar la misma aprobación (heartbeat) no la responde dos veces.
      await publish(
        base,
        session({
          sessionId: "s1",
          control: { endpoint: control.sockPath },
          approvals: [declaredChoiceApproval()]
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(control.frames.length, 1, "sin respuesta duplicada");
    });
  } finally {
    await control.close();
  }
});

test("cuestionario multi-pregunta sintetiza una línea por pregunta", async () => {
  const control = await createMockControl();
  try {
    await withServer({}, async (base) => {
      await publish(
        base,
        session({
          sessionId: "s-multi",
          control: { endpoint: control.sockPath },
          approvals: [
            {
              id: "ap-multi",
              kind: "question",
              summary: "¿Modo?",
              askedAt: 1,
              questions: [
                { q: "¿Modo?", type: "radio", options: ["Rápido", "Completo"] },
                { q: "¿Extras?", type: "check", options: ["Logs", "Health"] }
              ],
              autoAnswerRecommendedOptions: ["Rápido", "Logs"]
            }
          ]
        })
      );
      await waitFor(() => control.frames.length > 0);
      assert.equal(control.frames.length, 1);
      assert.equal(control.frames[0].command, "answer");
      assert.equal(control.frames[0].text, "¿Modo?: Rápido\n¿Extras?: Logs");
    });
  } finally {
    await control.close();
  }
});

test("kind=confirm nunca se auto-responde aunque declare recomendaciones", async () => {
  const control = await createMockControl();
  try {
    await withServer({}, async (base) => {
      await publish(
        base,
        session({
          sessionId: "s-confirm",
          control: { endpoint: control.sockPath },
          approvals: [declaredChoiceApproval({ id: "ap-confirm", kind: "confirm", summary: "git push" })]
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(control.frames.length, 0);
      const entries = (await (await fetch(`${base}/autoanswers`, { headers: auth })).json()) as unknown[];
      assert.equal(entries.length, 0);
    });
  } finally {
    await control.close();
  }
});

test("allowCustomResponse=false nunca se auto-responde", async () => {
  const control = await createMockControl();
  try {
    await withServer({}, async (base) => {
      await publish(
        base,
        session({
          sessionId: "s-closed",
          control: { endpoint: control.sockPath },
          approvals: [declaredChoiceApproval({ id: "ap-closed", allowCustomResponse: false })]
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(control.frames.length, 0);
    });
  } finally {
    await control.close();
  }
});

test("recomendación ausente o con etiqueta que no existe deja la aprobación pendiente", async () => {
  const control = await createMockControl();
  try {
    await withServer({}, async (base) => {
      const { autoAnswerRecommendedOptions: _omit, ...withoutDeclaration } = declaredChoiceApproval({ id: "ap-none" });
      await publish(
        base,
        session({
          sessionId: "s-pending",
          control: { endpoint: control.sockPath },
          approvals: [
            withoutDeclaration,
            declaredChoiceApproval({ id: "ap-mismatch", autoAnswerRecommendedOptions: ["Quizá"] }),
            declaredChoiceApproval({ id: "ap-short", autoAnswerRecommendedOptions: ["Sí", "No"] })
          ]
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(control.frames.length, 0);
      const entries = (await (await fetch(`${base}/autoanswers`, { headers: auth })).json()) as unknown[];
      assert.equal(entries.length, 0);
    });
  } finally {
    await control.close();
  }
});

test("sin canal de control disponible la aprobación queda pendiente, no se descarta ni audita", async () => {
  await withServer({}, async (base) => {
    await publish(base, session({ sessionId: "s-offline", approvals: [declaredChoiceApproval()] }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const entries = (await (await fetch(`${base}/autoanswers`, { headers: auth })).json()) as unknown[];
    assert.equal(entries.length, 0);
    const aggregate = (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as {
      sessions: Array<{ sessionId: string; approvals: unknown[] }>;
    };
    const live = aggregate.sessions.find((s) => s.sessionId === "s-offline");
    assert.ok(live, "la sesión sigue publicada");
    assert.equal(live.approvals.length, 1, "la aprobación sigue pendiente");
  });
});

test("política desactivada (autoAnswerReversible:false) deja todo pendiente", async () => {
  const control = await createMockControl();
  try {
    await withServer({ autoAnswerReversible: false }, async (base) => {
      await publish(
        base,
        session({
          sessionId: "s-disabled",
          control: { endpoint: control.sockPath },
          approvals: [declaredChoiceApproval()]
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(control.frames.length, 0);
      const entries = (await (await fetch(`${base}/autoanswers`, { headers: auth })).json()) as unknown[];
      assert.equal(entries.length, 0);
    });
  } finally {
    await control.close();
  }
});

test("/autoanswers devuelve el ring más reciente primero", async () => {
  const control = await createMockControl();
  try {
    await withServer({}, async (base) => {
      await publish(
        base,
        session({
          sessionId: "s-a",
          control: { endpoint: control.sockPath },
          approvals: [declaredChoiceApproval({ id: "ap-a" })]
        })
      );
      await waitFor(() => control.frames.length >= 1);
      await new Promise((resolve) => setTimeout(resolve, 30));
      await publish(
        base,
        session({
          sessionId: "s-b",
          control: { endpoint: control.sockPath },
          approvals: [declaredChoiceApproval({ id: "ap-b" })]
        })
      );
      await waitFor(() => control.frames.length >= 2);
      let entries: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 40 && entries.length < 2; i++) {
        entries = (await (await fetch(`${base}/autoanswers`, { headers: auth })).json()) as Array<
          Record<string, unknown>
        >;
        if (entries.length < 2) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(entries.length, 2);
      assert.equal(entries[0].approvalId, "ap-b", "más reciente primero");
      assert.equal(entries[1].approvalId, "ap-a");
    });
  } finally {
    await control.close();
  }
});

test("el texto sintetizado es parseable por el wrapper de la extensión (mismo formato que la PWA)", async () => {
  const control = await createMockControl();
  try {
    await withServer({}, async (base) => {
      await publish(
        base,
        session({
          sessionId: "s-roundtrip",
          control: { endpoint: control.sockPath },
          approvals: [
            {
              id: "ap-roundtrip",
              kind: "question",
              summary: "¿Color?",
              askedAt: 1,
              questions: [
                { q: "¿Color?", type: "radio", options: ["Azul", "Rojo"] },
                { q: "¿Extras?", type: "check", options: ["Logs", "Health"] }
              ],
              autoAnswerRecommendedOptions: ["Azul", "Logs"]
            }
          ]
        })
      );
      await waitFor(() => control.frames.length > 0);
      const text = String(control.frames[0].text ?? "");
      assert.equal(text, "¿Color?: Azul\n¿Extras?: Logs");
      // rowsFromPhoneText (ask-wrapper) matches `${question}: ${label}` lines.
      const lines = text.split("\n");
      assert.ok(lines[0].startsWith("¿Color?:") && lines[0].includes("Azul"));
      assert.ok(lines[1].startsWith("¿Extras?:") && lines[1].includes("Logs"));
    });
  } finally {
    await control.close();
  }
});

test("PRESERVE: publicar sin declaración no altera las aprobaciones existentes", async () => {
  await withServer({}, async (base) => {
    const approval = {
      id: "ap-plain",
      kind: "choice",
      summary: "¿Pregunta normal?",
      askedAt: 42,
      questions: [{ q: "¿Pregunta normal?", type: "radio", options: ["A", "B"] }]
    };
    await publish(base, session({ sessionId: "s-plain", approvals: [approval] }));
    const aggregate = (await (await fetch(`${base}/sessions`, { headers: auth })).json()) as {
      sessions: Array<{ sessionId: string; approvals: Array<Record<string, unknown>> }>;
    };
    const live = aggregate.sessions.find((s) => s.sessionId === "s-plain");
    assert.ok(live);
    assert.equal(live.approvals.length, 1);
    assert.equal(live.approvals[0].id, "ap-plain");
    assert.equal("autoAnswerRecommendedOptions" in live.approvals[0], false);
    assert.equal("allowCustomResponse" in live.approvals[0], false);
  });
});
