import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(repoRoot, "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("el rail ya no muestra preguntas: la bandeja PendingInbox fue retirada", () => {
  const main = source("main.tsx");
  assert.doesNotMatch(main, /<PendingInbox\b/, "sin montaje de la bandeja en el rail");
  assert.equal(
    existsSync(join(srcDir, "components", "PendingInbox.tsx")),
    false,
    "el componente de la bandeja del rail ya no existe"
  );
});

test("las preguntas pendientes se responden desde la cola de Inicio", () => {
  const home = source("components/HomeView.tsx");
  assert.match(home, /en espera/, "cola de aprobación visible en Inicio");
  assert.match(home, /fetch\(\s*["']\.\/answer["']/, "respuesta inline desde Inicio");
});
