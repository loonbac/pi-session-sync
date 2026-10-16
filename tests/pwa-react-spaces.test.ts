import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("the React app reads the live aggregate, not demo data", () => {
  const main = source("main.tsx");
  assert.match(main, /\/sessions/, "pide el agregado al daemon");
  assert.match(main, /Authorization/, "con el token del dispositivo");
});

test("live sessions render as Task Rows grouped by project", () => {
  const main = source("main.tsx");
  assert.match(main, /TaskRows/, "las sesiones se pintan con Task Rows");
  assert.match(main, /groupByProject|joinSpacesWithSessions/, "agrupadas por proyecto como hoy");
});
