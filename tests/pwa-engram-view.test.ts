import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("EngramView renders all four engram-view tabs and reads /engram/* API endpoints", () => {
  const view = source("components/EngramView.tsx");
  assert.match(view, /Memoria Engram/);
  assert.match(view, /\.\/engram\/meta/);
  assert.match(view, /\.\/engram\/stats/);
  assert.match(view, /\.\/engram\/observations/);
  assert.match(view, /\.\/engram\/sessions/);
  assert.match(view, /\.\/engram\/graph/);
  for (const label of ["Resumen", "Memorias", "Sesiones", "Grafo"]) {
    assert.match(view, new RegExp(label), `incluye pestaña ${label}`);
  }
  assert.match(view, /renderMarkdown/, "renderiza contenido markdown de la memoria");
  assert.match(view, /Historial de versiones/, "muestra historial de versiones");
});

test("main.tsx adds Memoria Engram rail action and mounts EngramView in place of chat", () => {
  const main = source("main.tsx");
  assert.match(main, /import EngramView from "\.\/components\/EngramView"/);
  assert.match(main, /<span className="roam-name">Memoria Engram<\/span>/);
  assert.match(main, /<EngramView/);
});
