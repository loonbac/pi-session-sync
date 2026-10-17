import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IDLE_POLL_INTERVAL_MS,
  ACTIVE_POLL_INTERVAL_MS,
  getPollIntervalMs,
  isSessionActive,
  isPartialEntry,
  partitionThreadEntries,
  shouldReduceMotion
} from "../client/src/lib/streaming.ts";
import { renderMarkdown } from "../client/src/lib/markdown.ts";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

function lib(name: string): string {
  return source(join("lib", name));
}

test("Contrato B: partitionThreadEntries separates synthetic partial from committed entries", () => {
  const synthetic = { id: "live-session-123", role: "assistant" as const, text: "Hola en progreso", partial: true };
  const history = [
    { id: "msg-1", timestamp: "2026-03-30T10:00:00.000Z", role: "user" as const, text: "Hola" },
    { id: "msg-2", timestamp: "2026-03-30T10:00:01.000Z", role: "assistant" as const, text: "Respuesta previa" }
  ];

  // History plus live partial
  const partitioned = partitionThreadEntries([...history, synthetic]);
  assert.equal(partitioned.partial?.id, "live-session-123", "extrae el parcial sintético");
  assert.equal(partitioned.partial?.text, "Hola en progreso");
  assert.equal(partitioned.committed.length, 2, "conserva solo las entradas comprometidas");
  assert.equal(partitioned.nextCursor, "2026-03-30T10:00:01.000Z", "el cursor solo avanza con entradas confirmadas");

  // Only partial (first poll during streaming)
  const onlyPartial = partitionThreadEntries([synthetic]);
  assert.equal(onlyPartial.partial?.id, "live-session-123");
  assert.deepEqual(onlyPartial.committed, []);
  assert.equal(onlyPartial.nextCursor, undefined, "un parcial nunca avanza el cursor de /thread");

  // Only committed (streaming finished, message committed to disk)
  const completeMsg = {
    id: "msg-3",
    timestamp: "2026-03-30T10:00:05.000Z",
    role: "assistant" as const,
    text: "Hola en progreso y terminada"
  };
  const completed = partitionThreadEntries([...history, completeMsg]);
  assert.equal(completed.partial, null, "sin parcial cuando la entrada ya está completa");
  assert.equal(completed.committed.length, 3);
  assert.equal(completed.nextCursor, "2026-03-30T10:00:05.000Z");

  // Empty entries
  const empty = partitionThreadEntries([]);
  assert.equal(empty.partial, null);
  assert.deepEqual(empty.committed, []);
  assert.equal(empty.nextCursor, undefined);
});

test("Contrato B: isPartialEntry detects the partial flag", () => {
  assert.equal(isPartialEntry({ partial: true }), true);
  assert.equal(isPartialEntry({ partial: false }), false);
  assert.equal(isPartialEntry({}), false);
});

test("Contrato B: getPollIntervalMs speeds to 1s only when visible AND (active OR partial)", () => {
  assert.equal(ACTIVE_POLL_INTERVAL_MS, 1000, "cadencia acelerada de 1s");
  assert.equal(IDLE_POLL_INTERVAL_MS, 2000, "cadencia normal de 2s");

  // Document visible + active session -> 1s
  assert.equal(getPollIntervalMs({ visible: true, active: true, hasPartial: false }), 1000);

  // Document visible + partial present -> 1s
  assert.equal(getPollIntervalMs({ visible: true, active: false, hasPartial: true }), 1000);

  // Document visible + active AND partial -> 1s
  assert.equal(getPollIntervalMs({ visible: true, active: true, hasPartial: true }), 1000);

  // Document visible but neither active nor partial -> 2s
  assert.equal(getPollIntervalMs({ visible: true, active: false, hasPartial: false }), 2000);

  // Document hidden -> always 2s, even if active or partial
  assert.equal(getPollIntervalMs({ visible: false, active: true, hasPartial: false }), 2000);
  assert.equal(getPollIntervalMs({ visible: false, active: false, hasPartial: true }), 2000);
  assert.equal(getPollIntervalMs({ visible: false, active: true, hasPartial: true }), 2000);
  assert.equal(getPollIntervalMs({ visible: false, active: false, hasPartial: false }), 2000);
});

test("Contrato B: isSessionActive distinguishes working states from idle/waiting", () => {
  assert.equal(isSessionActive("thinking"), true, "pensando es activo");
  assert.equal(isSessionActive("tooling"), true, "ejecutando herramienta es activo");
  assert.equal(isSessionActive("editing"), true, "editando es activo");
  assert.equal(isSessionActive("starting"), true, "iniciando es activo");

  assert.equal(isSessionActive("idle"), false, "idle no es activo");
  assert.equal(isSessionActive("blocked"), false, "esperando respuesta no acelera polling de streaming");
  assert.equal(isSessionActive("error"), false, "error no es activo");
  assert.equal(isSessionActive(""), false, "vacío no es activo");
});

test("shouldReduceMotion is safe without window or matchMedia", () => {
  assert.equal(typeof shouldReduceMotion(), "boolean", "retorna booleano de forma segura en Node");
});

test("S4: escape-first markdown formats complete entries safely once partial completes", () => {
  const text = "**hola** y `código` con <script>alert(1)</script>";
  const html = renderMarkdown(text);
  assert.match(html, /<strong>hola<\/strong>/, "markdown completo al terminar");
  assert.match(html, /<code>código<\/code>/, "código inline formateado");
  assert.match(html, /&lt;script&gt;/, "escape-first previene inyección");
});

test("Contrato B: chat.tsx implements 1s adaptive polling and live partial handling", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /getPollIntervalMs|pollInterval/i, "calcula el intervalo de poll según visibilidad y actividad");
  assert.match(chat, /partitionThreadEntries|partial/i, "gestiona la entrada sintética parcial");
  assert.match(chat, /StreamingText/, "el parcial se pinta con la pieza StreamingText");
  assert.match(lib("streaming-text.tsx"), /stream-caret/, "la pieza pinta el caret en el mensaje parcial");
  assert.match(chat, /overflow-wrap:anywhere|break-words/, "evita scroll horizontal en la burbuja");
  assert.match(lib("streaming-text.tsx"), /\[overflow-wrap:anywhere\]|whitespace-pre-wrap|leading-relaxed/, "la pieza no desborda el ancho");
});

test("motion.css defines keyframes blur-resolve with reduced-motion override", () => {
  const motion = source("motion.css");
  assert.match(motion, /@keyframes\s+blur-resolve/, "keyframes blur-resolve declarados en motion.css");
  assert.match(motion, /prefers-reduced-motion/, "motion.css conserva la regla para reducir movimiento");
});

