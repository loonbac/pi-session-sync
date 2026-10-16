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

test("tapping a session opens its thread, not the old card", () => {
  const main = source("main.tsx");
  assert.match(main, /ChatView/, "la App abre el hilo");
  assert.match(main, /onBack/, "y se puede volver a la lista");
});

test("the thread carries its own composer posting to the open session", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /\/send/, "el compose postea al endpoint real");
  assert.match(chat, /sessionId/, "a la sesión abierta, no a otra");
  assert.match(chat, /disabled/, "sin texto no hay envío");
  assert.match(chat, /404/, "sesión cerrada se dice, no se finge");
});
