import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function shell(): string {
  return readFileSync(join(pwaDir, "index.html"), "utf8");
}

test("a pasted token is remembered so installing does not break the app", () => {
  const html = shell();
  assert.match(html, /localStorage\.setItem\(["']piToken["']/, "el token se guarda en el teléfono");
  assert.match(html, /localStorage\.getItem\(["']piToken["']/, "y se reutiliza al abrir");
  assert.match(html, /pega tu token|paste.*token|token.*paste/i, "sin token hay dónde pegarlo, no solo un error");
});

test("the URL token still wins when present", () => {
  const html = shell();
  assert.match(
    html,
    /params\.get\(["']token["']\)/,
    "el ?token= de la URL sigue mandando cuando viene"
  );
});
