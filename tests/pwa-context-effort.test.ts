import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readThreadEntries } from "../src/shared/thread.js";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(here, "..", rel), "utf8");

test("readThreadEntries exposes per-turn token usage and model from the transcript", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-context-usage-"));
  try {
    const lines = [
      {
        type: "message",
        id: "m1",
        timestamp: "2026-12-30T10:00:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "hola" }] }
      },
      {
        type: "message",
        id: "m2",
        timestamp: "2026-12-30T10:00:05.000Z",
        message: {
          role: "assistant",
          model: "muse-ember-1.1",
          provider: "opencode-go",
          content: [{ type: "text", text: "respuesta con uso" }],
          usage: { input: 33462, output: 1786, cacheRead: 12000, cacheWrite: 500, totalTokens: 46748 }
        }
      },
      {
        type: "message",
        id: "m3",
        timestamp: "2026-12-30T10:00:09.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "sin uso registrado" }] }
      }
    ];
    mkdirSync(join(dir, "proj"), { recursive: true });
    writeFileSync(
      join(dir, "proj", "2026-12-30T10-00-00-000Z_sess-usage.jsonl"),
      lines.map((line) => JSON.stringify(line)).join("\n")
    );

    const entries = readThreadEntries(dir, "sess-usage")!;
    assert.ok(entries);
    const withUsage = entries.find((entry) => entry.id === "m2")!;
    assert.deepEqual(withUsage.usage, {
      input: 33462,
      output: 1786,
      cacheRead: 12000,
      cacheWrite: 500,
      totalTokens: 46748
    });
    assert.equal(withUsage.model, "muse-ember-1.1");
    const withoutUsage = entries.find((entry) => entry.id === "m3")!;
    assert.equal(withoutUsage.usage, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("context chip, effort selector, /thinking endpoint and extension handler are wired", () => {
  const chat = source("client/src/chat.tsx");
  const server = source("src/sync/server.ts");
  const extension = source("src/extension/index.ts");
  const controlServer = source("src/extension/control-server.ts");
  const types = source("src/shared/types.ts");

  assert.ok(chat.includes("Contexto usado"), "panel de contexto en el composer");
  assert.ok(chat.includes("Esfuerzo de razonamiento"), "selector de esfuerzo en el panel");
  assert.ok(chat.includes('fetch("./thinking"'), "el cliente aplica el esfuerzo vía POST /thinking");
  assert.ok(chat.includes("contextUsage"), "el chip calcula el uso desde las entries con usage");
  assert.match(chat, /w-\[300px\][^\n]*max-h-\[70vh\]/, "panel de contexto compacto (300px, alto por contenido)");
  assert.doesNotMatch(chat, /absolute inset-x-0 bottom-full z-20 mb-2 max-h-\[70vh\]/, "sin panel a todo el ancho del composer");

  assert.ok(server.includes('path === "/thinking"'), "endpoint /thinking en el daemon");
  assert.ok(server.includes('"set-thinking-level"'), "comando de control set-thinking-level");
  assert.ok(server.includes("contextWindow"), "el daemon preserva la ventana de contexto del catálogo");

  assert.ok(extension.includes("setThinkingLevel"), "la extensión aplica pi.setThinkingLevel");
  assert.ok(controlServer.includes('"set-thinking-level"'), "el socket de control admite set-thinking-level");
  assert.ok(types.includes("THINKING_LEVELS"), "niveles compartidos tipados");
});
