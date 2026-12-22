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

test("SubagentsPanel shows only active subagents with no Recientes tab and no mini prompt bar", () => {
  const panel = source("components/SubagentsPanel.tsx");
  assert.match(panel, /Activos/, "muestra la vista de Activos");
  assert.doesNotMatch(panel, /Recientes/, "no muestra tab ni texto de Recientes");
  assert.match(panel, /item\.label/, "muestra label del subagente");
  assert.match(panel, /item\.agent/, "muestra el rol/agente");
  assert.match(panel, /formatDuration/, "muestra el tiempo transcurrido");
  assert.match(panel, /item\.summary/, "muestra el resumen/paso actual");
  assert.match(panel, /fade-up/, "usa la animación fade-up del sistema");

  // Explicitly no mini prompt bar / composer.
  assert.doesNotMatch(panel, /<input\b/i, "no incluye input de prompt");
  assert.doesNotMatch(panel, /<textarea\b/i, "no incluye textarea de prompt");
  assert.doesNotMatch(panel, /onSend|Chat prompt|aria-label="Send"/i, "no incluye envío de mensajes");
});

test("main.tsx fetches active /subagents and mounts SubagentsPanel without touching footer", () => {
  const main = source("main.tsx");
  assert.match(main, /SubagentsPanel/, "importa y monta SubagentsPanel");
  assert.match(main, /\.\/subagents\?active=true/, "consulta GET /subagents?active=true al daemon");
  assert.match(main, /setSubagentCount/, "sincroniza el contador vivo del agregado");

  const footer = main.slice(main.indexOf('<footer className="roam-foot">'), main.indexOf("</footer>"));
  assert.doesNotMatch(footer, /Subagents/, "el pie del rail sigue solo con ThemeToggle");
});
