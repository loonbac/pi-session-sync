import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { formatElapsed } from "../client/src/lib/work-indicator.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(here, "..", rel), "utf8");

test("el cronómetro del indicador se lee en segundos y en minutos", () => {
  assert.equal(formatElapsed(0), "0.0s");
  assert.equal(formatElapsed(123), "12.3s");
  assert.equal(formatElapsed(599), "59.9s", "justo antes del minuto sigue en segundos");
  assert.equal(formatElapsed(650), "1m 5.0s");
  assert.equal(formatElapsed(6000), "10m 0.0s");
});

test("el hilo muestra el indicador de trabajo en vez de la línea vieja", () => {
  const chat = source("client/src/chat.tsx");
  assert.match(chat, /WorkIndicator/, "el hilo monta el indicador después del mensaje");
  assert.doesNotMatch(chat, /escribiendo/, "la línea 'escribiendo…' se retiró: la reemplaza el indicador");
  assert.match(chat, /espera tu respuesta/, "el estado bloqueado sigue en la cabecera");
  assert.match(chat, /algo falló en la sesión/, "el estado de error sigue en la cabecera");
});

test("el indicador no arrastra la variante con video remoto", () => {
  const src = source("client/src/lib/work-indicator.tsx");
  assert.doesNotMatch(src, /<video|https?:\/\//, "sin video ni dependencia de red");
  assert.match(src, /pixel-on/, "usa el keyframe del barrido de píxeles");
  assert.match(src, /shimmer-text/, "y el del brillo de la etiqueta");
  assert.match(src, /role="status"/, "se anuncia como estado para lectores de pantalla");
});
