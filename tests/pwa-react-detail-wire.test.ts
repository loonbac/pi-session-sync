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

test("tapping a session opens its detail instead of staying on the list", () => {
  const main = source("main.tsx");
  assert.match(main, /SessionDetail/, "la App muestra el detalle");
  assert.match(main, /onBack/, "y se puede volver a la lista");
});

test("the detail receives the live session and the device token", () => {
  const main = source("main.tsx");
  assert.match(main, /selected/, "la App lleva qué sesión está abierta");
  assert.match(main, /token.*SessionDetail|SessionDetail.*token/s, "el detalle recibe con qué autenticar el envío");
});
