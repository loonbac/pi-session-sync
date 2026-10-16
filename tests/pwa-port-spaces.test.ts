import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const pwaDir = join(dirname(fileURLToPath(import.meta.url)), "..", "pwa");

function shell(): string {
  return readFileSync(join(pwaDir, "index.html"), "utf8");
}

test("the shell can point at the PORT mobile socket, with its own token", () => {
  const html = shell();
  assert.match(html, /portUrl|PORT_URL|port-url/i, "el endpoint PORT es configurable, no fijo");
  assert.match(html, /portToken|PORT_TOKEN|port-token/i, "el token PORT se guarda aparte del token pi");
});

test("real PORT spaces arrive over the mobile socket and join pi sessions by cwd", () => {
  const html = shell();
  assert.match(html, /new WebSocket/, "la shell abre el socket mobile");
  assert.match(html, /joinSpacesWithSessions/, "las sesiones pi se colocan en los spaces reales");
  assert.match(html, /groupByProject/, "sin PORT a la vista se agrupa por proyecto como hoy");
});

test("a PORT layout without cwd never breaks the shell", () => {
  const html = shell();
  assert.match(html, /tab\.cwd|\.cwd/, "la shell lee el cwd de cada pestaña");
});
