import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOT_ICON_PALETTE, reconcileBotColors } from "../client/src/lib/bot-colors.js";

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
  assert.match(icon, /size = 26/, "tamaño legible para la lista de sesiones");
  assert.match(icon, /<circle cx="12" cy="12" r="10"/, "cabeza circular sin cortes en los bordes");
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
  assert.match(taskRows, /row\.botState \|\| isChildRow \? " has-lead" : ""/, "alinea la columna de icono");

  const main = source("main.tsx");
  assert.match(main, /const isOpen = source !== "transcript"/, "distingue sesiones abiertas de solo lectura");
  assert.match(main, /botState/, "asigna botState a sesiones abiertas");
  assert.match(main, /reconcileBotColors/, "asigna color aleatorio persistente por sesión abierta");
});

test("reconcileBotColors assigns distinct colors, preserves open sessions, and prunes closed ones", () => {
  const paletteSet = new Set<string>(BOT_ICON_PALETTE);
  let step = 0;
  const fixedRandom = () => ((step++ * 0.37) % 1);

  const first = reconcileBotColors({}, ["s1", "s2", "s3"], fixedRandom);
  assert.equal(Object.keys(first).length, 3);
  assert.equal(new Set(Object.values(first)).size, 3, "sin colisiones mientras haya colores libres");
  for (const color of Object.values(first)) {
    assert.ok(paletteSet.has(color));
  }

  // While s1 and s2 stay open their colors do not change, even as s3 closes and s4 opens.
  const second = reconcileBotColors(first, ["s1", "s2", "s4"], fixedRandom);
  assert.equal(second.s1, first.s1);
  assert.equal(second.s2, first.s2);
  assert.equal(second.s3, undefined, "sesión cerrada se elimina del mapa");
  assert.ok(paletteSet.has(second.s4));

  // Exceeding palette size still returns valid palette colors for every session.
  const manyIds = Array.from({ length: BOT_ICON_PALETTE.length + 4 }, (_, i) => `m-${i}`);
  const many = reconcileBotColors({}, manyIds, fixedRandom);
  assert.equal(Object.keys(many).length, manyIds.length);
  for (const color of Object.values(many)) {
    assert.ok(paletteSet.has(color));
  }
});
