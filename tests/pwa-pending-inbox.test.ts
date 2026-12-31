import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("PendingInbox existe y reutiliza ApprovalCard y ApprovalConfirm", () => {
  const src = source("components/PendingInbox.tsx");
  assert.match(src, /import\s+ApprovalCard\b[^;]*from\s+["']\.\/primitives\/ApprovalCard["']/);
  assert.match(src, /import\s+ApprovalConfirm\b[^;]*from\s+["']\.\/primitives\/ApprovalConfirm["']/);
  assert.doesNotMatch(src, /function\s+ApprovalCard\b/, "no se bifurca el componente");
  assert.doesNotMatch(src, /function\s+ApprovalConfirm\b/, "no se bifurca el componente");
});

test("PendingInbox: copia y estructura en español, pide a ./answer y ./autoanswers con auth", () => {
  const src = source("components/PendingInbox.tsx");
  assert.match(src, /Pendientes\s*·/);
  assert.match(src, /Auto-respondidas/);
  assert.match(src, /Abrir/);
  assert.match(src, /fetch\(\s*["']\.\/answer["']/);
  assert.match(src, /fetch\(\s*["']\.\/autoanswers["']/);
  assert.match(src, /authHeaders\(token\)/);
  assert.match(src, /granted\s*\?\s*["']Yes["']\s*:\s*["']No["']/);
  assert.match(src, /max-h-[^\s"']+[^"']*overflow-y-auto|overflow-y-auto[^"']*max-h-/);
  assert.doesNotMatch(src, /max-h-\[45vh\]/, "la lista exterior no recorta las tarjetas: scrollea el rail");
  assert.match(src, /max-h-\[46dvh\] overflow-y-auto overscroll-contain/, "cada tarjeta scrollea dentro de su propio alto acotado");
  assert.match(src, /onOpenSession/);
  assert.match(src, /onNotice/);
});

test("PendingInbox no muestra nada sin pendientes ni auto-respuestas", () => {
  const src = source("components/PendingInbox.tsx");
  assert.match(src, /if\s*\(\s*total\s*===\s*0\s*&&\s*autoAnswers\.length\s*===\s*0\s*\)\s*\{\s*return\s+null\s*;\s*\}/);
});

test("main.tsx monta PendingInbox en el rail, antes de WorkspacesSection", () => {
  const src = source("main.tsx");
  assert.match(src, /import\s+PendingInbox\s+from\s+["']\.\/components\/PendingInbox["']/);
  const inboxAt = src.indexOf("<PendingInbox");
  const workspacesAt = src.indexOf("<WorkspacesSection");
  assert.ok(inboxAt >= 0, "<PendingInbox se renderiza");
  assert.ok(workspacesAt >= 0, "<WorkspacesSection se renderiza");
  assert.ok(inboxAt < workspacesAt, "el inbox va arriba de WorkspacesSection en el rail");
  assert.match(src, /<PendingInbox[\s\S]*?token=\{token\}[\s\S]*?onOpenSession=\{setSelectedId\}/);
});
