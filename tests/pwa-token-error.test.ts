import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function shell(): string {
  return readFileSync(join(pwaDir, "index.html"), "utf8");
}

test("a wrong token says so instead of retrying forever without a way back", () => {
  const html = shell();
  assert.match(html, /status === 401/, "el 401 se distingue del fallo de red");
  assert.match(html, /tokenbox/, "con token malo vuelve el campo para pegarlo de nuevo");
  assert.match(html, /token incorrecto|token inv.lido/i, "y lo dice en palabras, no con un 401 crudo");
});

test("the token screen explains the one token that matters", () => {
  const html = shell();
  assert.match(
    html,
    /sesiones|agentes/i,
    "aclara que este token es el de las sesiones, no el de PORT"
  );
});
