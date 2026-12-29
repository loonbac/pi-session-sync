import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { formatElapsed, resolveWorkIndicatorLabel } from "../client/src/lib/work-indicator.tsx";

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
  assert.doesNotMatch(chat, /["'`]escribiendo/, "la línea 'escribiendo…' se retiró: la reemplaza el indicador");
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

test("resolveWorkIndicatorLabel muestra el indicador durante tareas en curso y herramientas", () => {
  const base = {
    activity: "idle",
    hasPartialText: false,
    hasActiveTodo: false,
    hasPendingApproval: false,
    isReachable: true
  };

  assert.equal(resolveWorkIndicatorLabel(base), "", "idle sin tarea activa no muestra indicador");
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, hasActiveTodo: true }),
    "tarea en curso",
    "idle con tarea in_progress en sesión alcanzable muestra el indicador"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, hasActiveTodo: true, isReachable: false }),
    "",
    "una sesión no alcanzable o de solo lectura nunca muestra indicador por todo viejo"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, hasActiveTodo: true, hasPendingApproval: true }),
    "",
    "mientras espera aprobación del usuario no muestra indicador"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, activity: "tooling", hasPartialText: true }),
    "trabajando",
    "mientras corre una herramienta se muestra aunque haya texto parcial previo en el turno"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, activity: "editing", hasPartialText: true }),
    "trabajando",
    "mientras edita se muestra aunque haya texto parcial previo"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, activity: "thinking", hasPartialText: false }),
    "pensando"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, activity: "thinking", hasPartialText: true }),
    "",
    "mientras fluye texto palabra por palabra en thinking, el indicador no estorba"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, activity: "starting", hasActiveTodo: true }),
    "",
    "en starting manda el estado de arranque"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, activity: "error", hasActiveTodo: true }),
    "",
    "en error no muestra indicador"
  );
  assert.equal(
    resolveWorkIndicatorLabel({ ...base, activity: "blocked", hasActiveTodo: true }),
    "",
    "en blocked no muestra indicador"
  );
});

test("el hilo conecta WorkIndicator con resolveWorkIndicatorLabel y las tareas en curso", () => {
  const chat = source("client/src/chat.tsx");
  assert.match(chat, /resolveWorkIndicatorLabel/, "chat delega la visibilidad del indicador al helper puro");
  assert.match(chat, /task\.status === "in_progress"/, "detecta tareas en curso desde todos");
});
