/**
 * El shell de pwa/ es salida de build y ya no se versiona: commitearlo obligaba
 * al revisor nativo a leer ~250 KB de minificado en cada rango y rechazaba el
 * candidato por presupuesto de contexto antes de leer una línea de fuente.
 *
 * Eso deja una precondición real: un clon nuevo no tiene shell. Este guardián
 * la cubre para la suite (vía `pretest`) y para cualquiera que lo corra a mano,
 * con un mensaje que dice qué falta en vez de fallar 404 por dentro.
 */
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = join(root, "pwa", "index.html");

if (existsSync(shell)) {
  process.exit(0);
}

console.log("pwa/index.html no está construido (es salida de build): desplegando el shell…");
const result = spawnSync("npm", ["run", "deploy"], {
  cwd: join(root, "client"),
  stdio: "inherit",
  shell: false
});

if (result.status !== 0) {
  console.error(
    "\nNo se pudo construir el shell. Corré a mano:\n  cd client && npm install && npm run deploy\n"
  );
  process.exit(result.status ?? 1);
}
