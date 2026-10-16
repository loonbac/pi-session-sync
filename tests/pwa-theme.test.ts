import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function style(): string {
  const html = readFileSync(join(pwaDir, "index.html"), "utf8");
  const match = html.match(/<style>([\s\S]*)<\/style>/);
  assert.ok(match, "la shell tiene su CSS en línea");
  return match[1];
}

test("the theme lives in variables, dark by default", () => {
  const css = style();
  assert.match(css, /:root\s*\{[^}]*--bg\s*:/, "fondo en variable");
  assert.match(css, /:root\s*\{[^}]*--fg\s*:/, "texto en variable");
  assert.match(css, /body\s*\{[^}]*background\s*:\s*var\(--bg\)/, "el cuerpo usa la variable, no un color fijo");
});

test("a light theme follows the phone, same states", () => {
  const css = style();
  assert.match(
    css,
    /@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)/,
    "el teléfono claro tiene su tema sin perder estados"
  );
  const block = css.slice(css.indexOf("prefers-color-scheme"));
  assert.match(block, /--bg\s*:/, "el tema claro redefine el fondo");
  assert.match(block, /--fg\s*:/, "el tema claro redefine el texto");
});
