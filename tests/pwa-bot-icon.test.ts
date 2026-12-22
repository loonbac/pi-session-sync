import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("BotIcon is an original theme-aware SVG supporting all session states", () => {
  const icon = source("components/BotIcon.tsx");
  assert.match(icon, /var\(--ink\)/, "usa el token de tinta para la cabeza");
  assert.match(icon, /var\(--canvas\)/, "usa el token de lienzo para los ojos");
  assert.match(icon, /aria-hidden="true"/, "es decorativo junto al nombre");
  for (const state of ["idle", "working", "attention", "error"]) {
    assert.match(icon, new RegExp(`"${state}"`), `soporta estado ${state}`);
  }
  assert.doesNotMatch(icon, /grok-bot-mark|HEAD_C|x\.ai\/bot/i, "no copia código ni artwork propietario");
});

test("motion.css defines BotIcon animations inside the reduced-motion safe sheet", () => {
  const css = source("motion.css");
  assert.match(css, /@keyframes bot-blink/);
  assert.match(css, /@keyframes bot-scan/);
  assert.match(css, /@keyframes bot-bob/);
  assert.match(css, /prefers-reduced-motion/);
});

test("open Pi sessions display BotIcon inside TaskRows while transcript-only sessions do not", () => {
  const taskRows = source("components/primitives/TaskRows.tsx");
  assert.match(taskRows, /BotIcon/, "TaskRows renderiza BotIcon");
  assert.match(taskRows, /row\.botState/, "usa la prop opcional botState");
  assert.match(taskRows, /row\.botState \? " has-lead" : ""/, "alinea la columna de icono");

  const main = source("main.tsx");
  assert.match(main, /const isOpen = source !== "transcript"/, "distingue sesiones abiertas de solo lectura");
  assert.match(main, /botState/, "asigna botState a sesiones abiertas");
});
