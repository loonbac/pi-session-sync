import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function shell(): string {
  return readFileSync(join(pwaDir, "index.html"), "utf8");
}

test("the shell says visibly when the phone itself is offline", () => {
  const html = shell();
  assert.match(html, /navigator\.onLine/, "lee el estado de red del teléfono");
  assert.match(html, /addEventListener\(["']offline["']/, "reacciona al perder la red");
  assert.match(html, /addEventListener\(["']online["']/, "reacciona al recuperarla");
});

test("going offline explains and going back online resumes without reload", () => {
  const html = shell();
  assert.match(html, /sin conexi.n/i, "el estado offline se ve en la pantalla");
  const start = html.indexOf("addEventListener(\"online\"");
  assert.ok(start >= 0);
  const handler = html.slice(start, start + 400);
  assert.match(handler, /tick\(\)|refresh\(\)/, "al volver la red retoma solo, sin recargar");
});
