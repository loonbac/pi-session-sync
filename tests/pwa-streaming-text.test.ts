import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { textToTokens, WORD_MS } from "../client/src/lib/streaming.ts";

const here = dirname(fileURLToPath(import.meta.url));
const libSrc = readFileSync(join(here, "..", "client", "src", "lib", "streaming-text.tsx"), "utf8");
const chatSrc = readFileSync(join(here, "..", "client", "src", "chat.tsx"), "utf8");

test("session text becomes streamable word tokens", () => {
  assert.deepEqual(textToTokens("hola mundo cruel"), ["hola", "mundo", "cruel"]);
  assert.deepEqual(textToTokens("  muchos   espacios  "), ["muchos", "espacios"]);
  assert.deepEqual(textToTokens(""), [], "vacío no emite nada");
});

test("the stream ticks at the user's pace", () => {
  assert.equal(WORD_MS, 55, "55ms por palabra como la pieza original");
  assert.match(libSrc, /WORD_MS/, "la pieza usa ese ritmo");
});

test("the piece keeps the user's look with honest behavior", () => {
  assert.match(libSrc, /stream-caret/, "caret mientras transmite");
  assert.match(libSrc, /navigator\.clipboard/, "copiar usa el portapapeles real");
  assert.match(libSrc, /onRetry/, "reintentar recarga el hilo");
  assert.match(libSrc, /shouldReduceMotion/, "respeta movimiento reducido");
  assert.doesNotMatch(libSrc, /followUps\.map/, "sin follow-ups fingidos");
  assert.doesNotMatch(libSrc, /sources\.map/, "sin fuentes fingidas");
});

test("the chat wires the streaming look into assistant bubbles", () => {
  assert.match(chatSrc, /streaming-text/, "importa la pieza StreamingText");
  assert.match(chatSrc, /MessageActions/, "acciones copiar/reintentar al completar");
  assert.match(chatSrc, /textToTokens/, "convierte el parcial en tokens");
});

test("the streaming animations exist in the shipped styles", () => {
  const css = readFileSync(join(here, "..", "client", "src", "tokens.css"), "utf8");
  for (const name of ["pop-in", "fade-in", "fade-up", "stream-caret"]) {
    assert.ok(css.includes(name), `existe ${name}`);
  }
});

test("StreamingText applies blur-resolve reveal and ChatView consumes SSE livePartial", () => {
  assert.match(libSrc, /blur-resolve/, "cada palabra revelada usa blur-resolve salvo movimiento reducido");
  assert.match(chatSrc, /livePartial\?:/, "ChatView recibe livePartial directo desde SSE");
  const mainSrc = readFileSync(join(here, "..", "client", "src", "main.tsx"), "utf8");
  assert.match(mainSrc, /livePartial=\{selected\.livePartial\}/, "main.tsx pasa livePartial de la sesión SSE al chat");
});
