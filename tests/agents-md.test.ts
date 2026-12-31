import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("AGENTS.md keeps the CI-local rule (checks run before commit; GitHub CI only attests)", () => {
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.match(agents, /## 9\. CI local con atestación firmada/, "la sección 9 sigue presente");
  assert.match(agents, /CI no las vuelve a ejecutar/, "GitHub CI no re-ejecuta checks: solo verifica la atestación");
  assert.match(agents, /pool de runners/, "los checks corren en el pool de runners antes del commit/PR");
});
