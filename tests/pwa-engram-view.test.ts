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

test("EngramView provides a minimal overview -> project -> reading flow backed by /engram/*", () => {
  const view = source("components/EngramView.tsx");
  assert.match(view, /Memoria Engram/);
  assert.match(view, /\.\/engram\/meta/);
  assert.match(view, /\.\/engram\/stats/);
  assert.match(view, /\.\/engram\/observations/);
  assert.match(view, /Proyectos/, "muestra la lista de proyectos en el resumen");
  assert.match(view, /Recientes/, "muestra memorias recientes en el resumen");
  assert.match(view, /renderMarkdown/, "renderiza contenido markdown para lectura sencilla");
  assert.match(view, /Historial de versiones/, "permite consultar versiones anteriores cuando existen");
});

test("main.tsx adds Memoria Engram rail action and mounts EngramView in place of chat", () => {
  const main = source("main.tsx");
  assert.match(main, /lazy\(\(\) => import\("\.\/components\/EngramView"\)\)/, "EngramView se carga lazy");
  assert.match(source("components/HomeView.tsx"), /Memoria Engram/, "chip de Inicio a Memoria Engram");
  assert.match(main, /onOpenEngram=\{\(\) => withViewTransition\(\(\) => setMainView\(\{ kind: "engram"/, "el chip de Inicio abre EngramView");
  assert.match(main, /<EngramView/);
});
