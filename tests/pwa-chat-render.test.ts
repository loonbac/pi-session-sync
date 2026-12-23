import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdown } from "../client/src/lib/markdown.ts";

test("markdown renders the common session symbols", () => {
  const html = renderMarkdown("**hola** y `cod`");
  assert.match(html, /<strong>hola<\/strong>/, "negrita legible");
  assert.match(html, /<code>cod<\/code>/, "código inline legible");
  assert.doesNotMatch(html, /\*\*hola\*\*/, "sin asteriscos crudos");
});

test("markdown never lets session text become markup", () => {
  const html = renderMarkdown('<script>alert("x")</script> **y** [t](https://a.b)');
  assert.doesNotMatch(html, /<script>/, "el script ajeno no pasa");
  assert.match(html, /&lt;script&gt;/, "el script ajeno se ve como texto");
  assert.match(html, /<a href="https:\/\/a\.b" rel="noopener">t<\/a>/, "los enlaces sí abren");
});

test("markdown keeps lists and long tokens inside the bubble", () => {
  const html = renderMarkdown("- uno\n- dos\n\n/tmp/5B1D0767-ACC0-42DF-B7A8-2C4EF5E2B118.jpeg");
  assert.match(html, /<ul>/, "listas con viñetas");
  assert.match(html, /5B1D0767/, "tokens largos se conservan íntegros");
});

test("when complete entry arrives, escape-first markdown handles formatted blocks cleanly", () => {
  const completeText = "Aquí está el resultado:\n```ts\nconst x = 42;\n```\n*listo*";
  const html = renderMarkdown(completeText);
  assert.match(html, /<pre><code>const x = 42;<\/code><\/pre>/, "bloque de código delimitado");
  assert.match(html, /<em>listo<\/em>/, "énfasis de markdown");
  assert.match(html, /<p>Aquí está el resultado:<\/p>/, "párrafo formateado");
});

test("the session list renders dense compact rows with inline details", () => {
  const taskRowsPath = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src", "components", "primitives", "TaskRows.tsx");
  const taskRows = readFileSync(taskRowsPath, "utf8");
  assert.ok(!taskRows.includes("min-h-[196px]"), "sin espacio vertical muerto min-h-[196px]");
  assert.ok(!taskRows.includes("grid-cols-[24px_1fr]"), "sin acordeón desplegable pesado con sangría");
  assert.match(taskRows, /row\.details/, "detalles presentes en la fila");
  assert.match(taskRows, /d\.label[\s\S]*d\.meta/, "detalles mostrados inline");
});

test("la fila conserva el pill de estado al lado del título", () => {
  const taskRowsPath = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src", "components", "primitives", "TaskRows.tsx");
  const taskRows = readFileSync(taskRowsPath, "utf8");
  // Un edit que borró este render dejó la lista sin estado visible y ningún
  // test lo notó; la revisión nativa lo marcó como advertencia, no como bloqueo.
  assert.match(
    taskRows,
    /\{row\.label\}[\s\S]{0,600}\{pillFor\(row\)\}/,
    "el estado de la sesión se ve en la fila, no solo por el detalle"
  );
});

test("the session list uses compact group headers and a smaller empty state", () => {
  const mainPath = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src", "main.tsx");
  const main = readFileSync(mainPath, "utf8");
  assert.match(main, /<h2[^>]*text-\[1[012]\.?[0-9]?px\][^>]*>[^<]*\{group\.name\}/, "encabezados de grupo compactos");
  assert.match(main, /Sin sesiones publicando[\s\S]*reinicia tus sesiones/i, "estado vacío guía al usuario");
  const emptyState = main.match(/Sin sesiones publicando<\/h2>[\s\S]*?<\/p>/);
  assert.ok(emptyState, "el estado vacío está presente");
  assert.ok(
    !/token/i.test(emptyState[0]),
    "el estado vacío no menciona un token: la entrada puede ser sin token (Cloudflare Access)"
  );
  assert.ok(!main.includes('rounded-card bg-surface p-4 shadow-card">\n          <h2 className="text-[15px]'), "el estado vacío no desperdicia padding de 4");
});


