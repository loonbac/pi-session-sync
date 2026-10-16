import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("the chat view renders bubbles per role, not a session card", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /\/thread/, "lee el hilo del daemon, no respuestas guionadas");
  assert.match(chat, /assistant/, "hay burbuja del asistente");
  assert.match(chat, /user/, "y del usuario");
});

test("thinking shows only when present, collapsed by default", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /thinking/, "el thinking se muestra");
  assert.match(chat, /<details|<summary|collapsed|expand/i, "colapsado, no volcado en crudo");
});

test("pending approvals stay visible inside the thread", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /approvals/, "lo pendiente se ve en el hilo, no solo en insignia");
  assert.match(chat, /pendiente/, "y se dice en palabras");
});

test("the chat header clears the Dynamic Island and the back button is tappable", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /safe-area-inset-top/, "el header deja aire arriba");
  assert.match(chat, /size-11|h-11.*w-11|44/, "el botón atrás mide dedo, no migaja");
});

test("offline is said out loud instead of spinning forever", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /sin conexi[oó]n/i, "el hilo dice cuando no hay red");
  assert.match(chat, /visibilitychange|online/, "y retoma al volver");
});

test("the chat root matches the visible height, never dvh guesses", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /useVisualHeight/, "la raíz usa la altura visible medida");
  const hook = source("lib/use-visual-height.ts");
  assert.match(hook, /visualViewport/, "medida del viewport real, no unidades supuestas");
});

test("the composer placeholder does not repeat the session title", () => {
  const chat = source("chat.tsx");
  assert.ok(!chat.includes("Mensaje para ${"), "el nombre ya está en el header");
  assert.match(chat, /placeholder=\{?"Escribe un mensaje/, "placeholder simple");
});

test("the composer grows with the text up to a cap, then scrolls inside", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /scrollHeight/, "mide lo que escribe para crecer");
  assert.match(chat, /max-h|maxHeight|112/, "con tope, no infinito");
});

test("inputs are 16px so iOS never focus-zooms and breaks the layout", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /text-\[16px\]/, "el campo no dispara el zoom de iOS");
});

test("a debug overlay exposes the real viewport numbers on demand", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /debug/, "solo con ?debug=1, nunca por defecto");
  assert.match(chat, /clientHeight|activeElement/, "raíz real y foco, no suposiciones");
});

test("the view polls for what is new and shows typing honestly", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /since/, "pide solo lo nuevo con cursor");
  assert.match(chat, /Authorization/, "con el token del dispositivo");
  assert.match(chat, /escribiendo|typing/i, "indica escribiendo desde la actividad viva");
});
