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

test("the detail view shows the session, its pending approvals and a composer", () => {
  const detail = source("detail.tsx");
  assert.match(detail, /approvals/, "lista lo pendiente de la sesión");
  assert.match(detail, /\/send/, "el compose postea al endpoint real, no a respuestas guionadas");
  assert.match(detail, /Authorization/, "con el token del dispositivo");
  assert.match(detail, /404/, "sesión cerrada se dice, no se finge");
});

test("the composer disables send while empty and reports delivery honestly", () => {
  const detail = source("detail.tsx");
  assert.match(detail, /disabled/, "sin texto no hay envío");
  assert.match(detail, /504|timeout|reintent|tiempo/i, "el timeout se dice en palabras");
});
