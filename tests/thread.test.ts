import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import type { SessionManager } from "../src/sync/session-manager.js";
import { readHeadEntries, readLatestThinkingLevel, readThreadEntries, readTodoState } from "../src/shared/thread.js";

const TOKEN = "device-token-for-tests";
const SESSION_ID = "thread-session-1";

function fixtureTranscript(dir: string): void {
  const lines = [
    { type: "message", id: "m1", timestamp: "2026-10-16T16:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "hola, ¿qué hora es?" }] } },
    { type: "message", id: "m2", timestamp: "2026-10-16T16:00:05.000Z", message: { role: "assistant", content: [{ type: "thinking", thinking: "miro el reloj del sistema" }, { type: "text", text: "Son las once y media." }] } },
    { type: "custom_message", customType: "pi-sync-daemon", content: "ruido interno", display: false, details: {} },
    { type: "message", id: "m3", timestamp: "2026-10-16T16:00:09.000Z", message: { role: "assistant", content: [{ type: "text", text: "¿Algo más?" }] } }
  ];
  mkdirSync(join(dir, "proj"), { recursive: true });
  writeFileSync(join(dir, "proj", `2026-10-16T16-00-00-000Z_${SESSION_ID}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
}

async function withThreadServer(
  run: (context: { base: string; registry: ReturnType<typeof createSessionRegistry>; sessionsDir: string }) => Promise<void>,
  extra?: { sessionManager?: SessionManager }
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-thread-"));
  try {
    fixtureTranscript(dir);
    const registry = createSessionRegistry({ sessionTtlMs: 0 });
    const server: Server = createSyncServer({
      registry,
      token: TOKEN,
      subagentCount: () => 0,
      sessionsDir: dir,
      ...(extra?.sessionManager ? { sessionManager: extra.sessionManager } : {})
    });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", reject);
      server.listen(0, "127.0.0.1");
    });
    const port = (server.address() as AddressInfo).port;
    try {
      await run({ base: `http://127.0.0.1:${port}`, registry, sessionsDir: dir });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function get(base: string, path: string, token?: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Error answers are plain text ("Unauthorized", "Not Found"), like the
    // other private endpoints. Only success carries JSON.
  }
  return { status: response.status, body };
}

test("the thread needs the device token like every other private endpoint", async () => {
  await withThreadServer(async ({ base }) => {
    const { status } = await get(base, `/thread?sessionId=${SESSION_ID}`);
    assert.equal(status, 401);
  });
});

test("an unknown session is a 404, never an invented thread", async () => {
  await withThreadServer(async ({ base }) => {
    const { status } = await get(base, "/thread?sessionId=no-existe", TOKEN);
    assert.equal(status, 404);
  });
});

test("a published live session with no transcript yet answers 200 with an empty thread, never 404", async () => {
  await withThreadServer(async ({ base }) => {
    const published = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId: "live-sin-transcript",
        name: "nueva",
        cwd: "/tmp/nueva",
        provider: "demo",
        model: "demo",
        activity: "idle",
        startedAt: 1792193670,
        approvals: []
      })
    });
    assert.equal(published.status, 204, "la sesión se publica en el registro");

    const { status, body } = await get(base, "/thread?sessionId=live-sin-transcript", TOKEN);
    assert.equal(status, 200, "una sesión viva sin .jsonl todavía no es un 404");
    assert.deepEqual(body, { entries: [], todos: [] });
  });
});

test("a managed session that is still starting with no transcript answers 200 with an empty thread", async () => {
  const manager: SessionManager = {
    start: async () => {
      throw new Error("no se usa en esta prueba");
    },
    stop: async () => {},
    stopAll: async () => {},
    list: () => [{ sessionId: "starting-managed-1", workspaceId: "w1", path: "/tmp/w1", startedAt: 1 }]
  };
  await withThreadServer(
    async ({ base }) => {
      const { status, body } = await get(base, "/thread?sessionId=starting-managed-1", TOKEN);
      assert.equal(status, 200, "la sesión en arranque responde 200 vacío en vez de 404");
      assert.deepEqual(body, { entries: [], todos: [] });
    },
    { sessionManager: manager }
  );
});

test("a live session without transcript still carries its live partial", async () => {
  await withThreadServer(async ({ base }) => {
    const published = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId: "live-parcial-only",
        name: "demo",
        cwd: "/tmp",
        provider: "demo",
        model: "demo",
        activity: "thinking",
        startedAt: 1792193670,
        approvals: [],
        livePartial: { text: "hola en vivo", updatedAtMs: 1792193675000 }
      })
    });
    assert.equal(published.status, 204);

    const { status, body } = await get(base, "/thread?sessionId=live-parcial-only", TOKEN);
    assert.equal(status, 200);
    const entries = (body as { entries: Array<{ id: string; partial?: boolean; text: string }> }).entries;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, "live-live-parcial-only");
    assert.equal(entries[0].text, "hola en vivo");
    assert.equal(entries[0].partial, true);
  });
});

test("the thread carries role, text and thinking, skipping internal noise", async () => {
  await withThreadServer(async ({ base }) => {
    const { status, body } = await get(base, `/thread?sessionId=${SESSION_ID}`, TOKEN);
    assert.equal(status, 200);
    const entries = (body as { entries: unknown[] }).entries;
    assert.equal(entries.length, 3);
    const [user, assistant] = entries as [{ role: string; text: string }, { role: string; text: string; thinking: string }];
    assert.equal(user.role, "user");
    assert.match(user.text, /qué hora es/);
    assert.equal(assistant.role, "assistant");
    assert.match(assistant.thinking, /reloj del sistema/);
    assert.match(assistant.text, /once y media/);
  });
});

test("since= returns only what came after the cursor", async () => {
  await withThreadServer(async ({ base }) => {
    const { body } = await get(base, `/thread?sessionId=${SESSION_ID}&since=2026-10-16T16:00:06.000Z`, TOKEN);
    const entries = (body as { entries: { id: string }[] }).entries;
    assert.deepEqual(entries.map((e) => e.id), ["m3"]);
  });
});

test("live partial is appended as a synthetic entry when no complete entry is newer", async () => {
  await withThreadServer(async ({ base, registry, sessionsDir }) => {
    (registry as any).setLivePartial(SESSION_ID, {
      text: "generando respuesta en vivo...",
      updatedAtMs: Date.parse("2026-10-16T16:00:10.000Z")
    });

    const { status, body } = await get(base, `/thread?sessionId=${SESSION_ID}`, TOKEN);
    assert.equal(status, 200);
    const entries = (body as { entries: any[] }).entries;
    assert.equal(entries.length, 4);
    const last = entries[3];
    assert.deepEqual(last, {
      id: `live-${SESSION_ID}`,
      role: "assistant",
      text: "generando respuesta en vivo...",
      partial: true
    });

    // Verify transcript on disk was NEVER modified
    const diskContent = readFileSync(join(sessionsDir, "proj", `2026-10-16T16-00-00-000Z_${SESSION_ID}.jsonl`), "utf8");
    assert.equal(diskContent.includes("live-"), false);
    assert.equal(diskContent.includes("generando respuesta en vivo..."), false);
  });
});

test("complete entry wins when its timestamp is posterior to the live partial", async () => {
  await withThreadServer(async ({ base, registry }) => {
    // Transcript has entries up to 2026-10-16T16:00:09.000Z.
    // Live partial with an older timestamp should be ignored ("el completo siempre gana").
    (registry as any).setLivePartial(SESSION_ID, {
      text: "parcial viejo que ya terminó",
      updatedAtMs: Date.parse("2026-10-16T16:00:04.000Z")
    });

    const { status, body } = await get(base, `/thread?sessionId=${SESSION_ID}`, TOKEN);
    assert.equal(status, 200);
    const entries = (body as { entries: any[] }).entries;
    assert.equal(entries.length, 3);
    assert.equal(entries.some((e) => e.id === `live-${SESSION_ID}`), false);
  });
});

test("live partial is appended alongside since= filtered entries when partial is newer", async () => {
  await withThreadServer(async ({ base, registry }) => {
    (registry as any).setLivePartial(SESSION_ID, {
      text: "continuación en streaming",
      updatedAtMs: Date.parse("2026-10-16T16:00:10.000Z")
    });

    const { status, body } = await get(
      base,
      `/thread?sessionId=${SESSION_ID}&since=2026-10-16T16:00:06.000Z`,
      TOKEN
    );
    assert.equal(status, 200);
    const entries = (body as any[]).entries ?? (body as { entries: any[] }).entries;
    assert.equal(entries.length, 2);
    assert.equal(entries[0].id, "m3");
    assert.deepEqual(entries[1], {
      id: `live-${SESSION_ID}`,
      role: "assistant",
      text: "continuación en streaming",
      partial: true
    });
  });
});

test("PRESERVE: /thread without a live partial returns standard transcript entries unmodified", async () => {
  await withThreadServer(async ({ base }) => {
    const { status, body } = await get(base, `/thread?sessionId=${SESSION_ID}`, TOKEN);
    assert.equal(status, 200);
    const entries = (body as { entries: { id: string; partial?: boolean }[] }).entries;
    assert.equal(entries.length, 3);
    assert.equal(entries.some((e) => e.partial === true), false);
  });
});

test("transport notes from pi-sync-daemon convert to role:user with stripped prefix across correlation IDs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-transport-"));
  try {
    const lines = [
      {
        type: "custom_message",
        id: "t1",
        timestamp: "2026-10-16T16:01:00.000Z",
        customType: "gentle-agents.orchestrator-message",
        content: "Session message from pi-sync-daemon (correlation 01928374-abcd-ef01): hola desde el teléfono",
        display: true
      },
      {
        type: "custom_message",
        id: "t2",
        timestamp: "2026-10-16T16:01:05.000Z",
        customType: "gentle-agents.orchestrator-message",
        content: "Session message from pi-sync-daemon (correlation corr_456): ¿puedes revisar el archivo?",
        display: true
      },
      {
        type: "custom_message",
        id: "t3",
        timestamp: "2026-10-16T16:01:10.000Z",
        content: "Session message from pi-sync-daemon (correlation 9999): tercer mensaje",
        display: true
      },
      {
        type: "custom_message",
        id: "t4",
        timestamp: "2026-10-16T16:01:15.000Z",
        content: "Session message from pi-sync-daemon: mensaje sin correlation id",
        display: true
      },
      {
        type: "custom_message",
        id: "t5",
        timestamp: "2026-10-16T16:01:20.000Z",
        customType: "gentle-agents.orchestrator-message",
        content: "Session message from pi-sync-daemon (correlation abc-xyz): mensaje con details",
        display: true,
        details: { senderSessionId: "pi-sync-daemon" }
      },
      {
        type: "custom_message",
        id: "t6",
        timestamp: "2026-10-16T16:01:25.000Z",
        customType: "user-note",
        content: "nota no daemon",
        display: true
      }
    ];
    mkdirSync(join(dir, "proj"), { recursive: true });
    writeFileSync(join(dir, "proj", `2026-10-16T16-01-00-000Z_sess-transport.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));

    const entries = readThreadEntries(dir, "sess-transport")!;
    assert.ok(entries);
    assert.equal(entries.length, 6);

    assert.equal(entries[0].role, "user");
    assert.equal(entries[0].text, "hola desde el teléfono");

    assert.equal(entries[1].role, "user");
    assert.equal(entries[1].text, "¿puedes revisar el archivo?");

    assert.equal(entries[2].role, "user");
    assert.equal(entries[2].text, "tercer mensaje");

    assert.equal(entries[3].role, "user");
    assert.equal(entries[3].text, "mensaje sin correlation id");

    assert.equal(entries[4].role, "user");
    assert.equal(entries[4].text, "mensaje con details");

    // Regular custom messages remain notes
    assert.equal(entries[5].role, "note");
    assert.equal(entries[5].text, "nota no daemon");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an assistant message calling ask_user_choice with no text is extracted as question text instead of dropped", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-choice-"));
  try {
    const lines = [
      {
        type: "message",
        id: "m-q",
        timestamp: "2026-10-16T16:05:00.000Z",
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              name: "ask_user_choice",
              arguments: {
                question: "¿Deseas continuar?",
                options: [
                  { label: "Sí, continuar", description: "Sigue adelante" },
                  { label: "No, cancelar", description: "Cancela todo" }
                ]
              }
            }
          ]
        }
      }
    ];
    mkdirSync(join(dir, "proj"), { recursive: true });
    writeFileSync(join(dir, "proj", `2026-10-16T16-05-00-000Z_sess-choice.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));

    const entries = readThreadEntries(dir, "sess-choice")!;
    assert.ok(entries, "la transcripción se leyó");
    assert.equal(entries.length, 1, "el mensaje del asistente no se descartó por falta de texto plano");
    assert.equal(entries[0].role, "assistant");
    assert.match(entries[0].text, /¿Deseas continuar\?/);
    assert.match(entries[0].text, /Sí, continuar/);
    assert.match(entries[0].text, /No, cancelar/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readHeadEntries finds the first user message without reading the whole transcript", () => {
  const dir = mkdtempSync(join(tmpdir(), "head-entries-"));
  try {
    const lines = [
      { type: "session", id: SESSION_ID, timestamp: "2026-10-16T16:00:00.000Z", cwd: "/tmp/proj" },
      { type: "message", id: "m1", timestamp: "2026-10-16T16:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "primer mensaje del usuario" }] } },
      { type: "message", id: "m2", timestamp: "2026-10-16T16:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "x".repeat(5000) }] } }
    ];
    const file = join(dir, "t.jsonl");
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n"));
    const head = readHeadEntries(file, 1024);
    assert.equal(head[0]?.role, "user", "la cabeza contiene el primer mensaje de usuario");
    assert.match(head[0]?.text ?? "", /primer mensaje del usuario/);
    assert.ok(head.every((e) => e.text.length < 5000), "el chunk cortado no arrastra el mensaje gigante completo");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("incremental transcript cache updates entries, tool results, todos, thinking level, partial lines, and overwrites", () => {
  const dir = mkdtempSync(join(tmpdir(), "thread-inc-"));
  try {
    const sid = "sess-incremental-1";
    const projDir = join(dir, "proj");
    mkdirSync(projDir, { recursive: true });
    const file = join(projDir, `2026-10-16T16-05-00-000Z_${sid}.jsonl`);

    const initial = [
      { type: "session", id: sid, timestamp: "2026-10-16T16:00:00.000Z", cwd: "/tmp/proj" },
      { type: "thinking_level_change", thinkingLevel: "low" },
      {
        type: "message",
        id: "m1",
        timestamp: "2026-10-16T16:00:01.000Z",
        message: { role: "user", content: [{ type: "text", text: "hola" }] }
      },
      {
        type: "message",
        id: "m2",
        timestamp: "2026-10-16T16:00:02.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "pwd" } }]
        }
      }
    ];
    writeFileSync(file, initial.map((l) => JSON.stringify(l)).join("\n") + "\n");

    const first = readThreadEntries(dir, sid)!;
    assert.equal(first.length, 2);
    assert.equal(first[1]?.tools?.[0]?.output, undefined);
    assert.equal(readLatestThinkingLevel(dir, sid), "low");
    assert.deepEqual(readTodoState(dir, sid), []);

    // Append toolResult + todo + thinking_level_change + partial mid-write line
    const appended = [
      {
        type: "message",
        id: "m3",
        timestamp: "2026-10-16T16:00:03.000Z",
        message: { role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "/tmp/proj" }] }
      },
      {
        type: "message",
        id: "m4",
        timestamp: "2026-10-16T16:00:04.000Z",
        message: {
          role: "toolResult",
          toolName: "todo",
          details: { gentleTodo: { tasks: [{ id: 1, title: "Fix cache", status: "done" }] } }
        }
      },
      { type: "thinking_level_change", thinkingLevel: "high" }
    ];
    const finalLine = JSON.stringify({
      type: "message",
      id: "m5",
      timestamp: "2026-10-16T16:00:05.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "listo" }] }
    });
    const splitAt = Math.floor(finalLine.length / 2);
    appendFileSync(file, appended.map((l) => JSON.stringify(l)).join("\n") + "\n" + finalLine.slice(0, splitAt));

    const second = readThreadEntries(dir, sid)!;
    assert.equal(second.length, 2);
    assert.equal(second[1]?.tools?.[0]?.output, "/tmp/proj");
    assert.equal(readLatestThinkingLevel(dir, sid), "high");
    assert.deepEqual(readTodoState(dir, sid), [{ id: 1, title: "Fix cache", status: "done" }]);

    // Complete the partial line on next append
    appendFileSync(file, finalLine.slice(splitAt) + "\n");
    const third = readThreadEntries(dir, sid)!;
    assert.equal(third.length, 3);
    assert.equal(third[2]?.text, "listo");

    // In-place overwrite with larger content must invalidate via tail signature
    const overwritten = [
      { type: "session", id: sid, timestamp: "2026-10-16T16:10:00.000Z", cwd: "/tmp/proj" },
      { type: "thinking_level_change", thinkingLevel: "medium" },
      {
        type: "message",
        id: "new-1",
        timestamp: "2026-10-16T16:10:01.000Z",
        message: { role: "user", content: [{ type: "text", text: "reemplazado " + "z".repeat(2000) }] }
      }
    ];
    writeFileSync(file, overwritten.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const fourth = readThreadEntries(dir, sid)!;
    assert.equal(fourth.length, 1);
    assert.match(fourth[0]?.text ?? "", /^reemplazado z+/);
    assert.equal(readLatestThinkingLevel(dir, sid), "medium");
    assert.deepEqual(readTodoState(dir, sid), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

