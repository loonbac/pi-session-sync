import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDiffRows, buildToolCodeBlock } from "../client/src/lib/code-diff.ts";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("buildDiffRows produces context, deleted, and added rows with line numbers", () => {
  const rows = buildDiffRows("const a = 1;\nconst b = 2;\n", "const a = 1;\nconst b = 3;\nconst c = 4;\n");
  assert.equal(rows[0].type, "ctx");
  assert.equal(rows[0].old, 1);
  assert.equal(rows[0].cur, 1);

  const delRow = rows.find((r) => r.type === "del");
  const addRows = rows.filter((r) => r.type === "add");
  assert.ok(delRow, "incluye fila eliminada");
  assert.equal(delRow.old, 2);
  assert.equal(delRow.cur, null);
  assert.equal(addRows.length, 2, "incluye dos filas agregadas");
  assert.equal(addRows[0].cur, 2);
  assert.equal(addRows[1].cur, 3);
});

test("buildDiffRows highlights word-level changes on paired del/add lines", () => {
  const rows = buildDiffRows("return foo(1);", "return bar(1);");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].type, "del");
  assert.equal(rows[1].type, "add");
  assert.ok(
    rows[0].pieces.some((p) => p.change === "del" && p.text.includes("foo")),
    "marca la palabra eliminada",
  );
  assert.ok(
    rows[1].pieces.some((p) => p.change === "add" && p.text.includes("bar")),
    "marca la palabra agregada",
  );
  assert.ok(
    rows[0].pieces.some((p) => !p.change && p.text.includes("return")),
    "conserva el prefijo común sin resaltar",
  );
});

test("buildDiffRows caps output at maxRows", () => {
  const oldText = Array.from({ length: 30 }, (_, i) => `old ${i}`).join("\n");
  const newText = Array.from({ length: 30 }, (_, i) => `new ${i}`).join("\n");
  const rows = buildDiffRows(oldText, newText, 12);
  assert.equal(rows.length, 12, "respeta el límite maxRows");
});

test("buildToolCodeBlock handles edit single oldText/newText, edits[], and mcp_pi_edit", () => {
  const single = buildToolCodeBlock("edit", {
    path: "src/app.ts",
    oldText: "const x = 1;",
    newText: "const x = 2;",
  });
  assert.ok(single && single.variant === "Diff");
  assert.equal(single.filename, "src/app.ts");
  assert.equal(single.diff.length, 2);

  const multi = buildToolCodeBlock("mcp_pi_edit", {
    filePath: "src/multi.ts",
    edits: [
      { oldText: "a = 1", newText: "a = 2" },
      { oldText: "b = 3", newText: "b = 4" },
    ],
  });
  assert.ok(multi && multi.variant === "Diff");
  assert.equal(multi.filename, "src/multi.ts");
  assert.ok(multi.diff.length >= 4, "combina múltiples edits en el diff");
});

test("buildToolCodeBlock handles write with full copy code and maxLines cap, and returns null for bash", () => {
  const content = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
  const block = buildToolCodeBlock("mcp_pi_write", { path: "src/new.ts", content }, 5);
  assert.ok(block && block.variant === "Code");
  assert.equal(block.filename, "src/new.ts");
  assert.equal(block.lines.length, 5, "limita las líneas renderizadas a maxLines");
  assert.equal(block.code, content, "conserva el código completo para copiar");

  const bashBlock = buildToolCodeBlock("bash", { command: "ls -la" });
  assert.equal(bashBlock, null, "bash no genera CodeBlock");
});

test("CodeBlock, ToolChips, and chat.tsx carry the expected structural markers", () => {
  const codeBlock = source("components/CodeBlock.tsx");
  assert.match(codeBlock, /variant === "Diff"/, "soporta variante Diff");
  assert.match(codeBlock, /variant === "Code"/, "soporta variante Code");
  assert.match(codeBlock, /repeating-linear-gradient\(45deg, var\(--red\)/, "usa barra roja rayada para del");
  assert.match(codeBlock, /bg-green-tint/, "usa token bg-green-tint");
  assert.match(codeBlock, /bg-red-tint/, "usa token bg-red-tint");
  assert.match(codeBlock, /Copiar/, "incluye etiqueta Copiar");
  assert.match(codeBlock, /Copiado/, "incluye etiqueta Copiado");

  const toolChips = source("components/ToolChips.tsx");
  assert.match(toolChips, /CodeBlock/, "ToolChips renderiza CodeBlock");

  const chat = source("chat.tsx");
  assert.match(chat, /buildToolCodeBlock/, "chat.tsx construye codeBlock con buildToolCodeBlock");
});
