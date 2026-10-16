import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function shell(): string {
  return readFileSync(join(pwaDir, "index.html"), "utf8");
}

test("reduced motion is respected without losing any state", () => {
  const html = shell();
  assert.match(
    html,
    /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/,
    "sin movimiento para quien lo pide, pero con los mismos estados"
  );
  const block = html.slice(html.indexOf("prefers-reduced-motion"));
  assert.match(block, /transition\s*:\s*none/, "las transiciones se apagan");
  assert.match(block, /animation\s*:\s*none/, "las animaciones se apagan");
});
