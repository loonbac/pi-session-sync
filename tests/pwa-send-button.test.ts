import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sendButtonStyle } from "../client/src/lib/send-button.ts";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

test("sendButtonStyle: habilitado tinta plena; deshabilitado inset+borde con flecha legible", () => {
  assert.deepEqual(sendButtonStyle(true), {
    background: "var(--ink)",
    color: "var(--surface)",
    border: "1px solid transparent"
  });
  const disabled = sendButtonStyle(false);
  assert.equal(disabled.background, "var(--inset)", "el fondo deshabilitado es el inset del tema, no un gris medio");
  assert.equal(disabled.color, "var(--ink-3)", "la flecha deshabilitada usa tinta secundaria con contraste real");
  assert.equal(disabled.border, "1px solid var(--line-strong)", "el borde mantiene visible el círculo deshabilitado");
  assert.notEqual(disabled.background, "var(--line-strong)", "nada de gris sobre gris (era ~2:1 en oscuro)");
  assert.notEqual(disabled.color, "var(--ink-2)", "la flecha ya no es el gris claro que casi no se veía");
});

test("todos los botones de enviar usan el estilo compartido", () => {
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) {
        const text = readFileSync(path, "utf8");
        if (/background:\s*canSend \? "var\(--ink\)" : "var\(--line-strong\)"/.test(text)) {
          offenders.push(path.slice(srcDir.length + 1));
        }
      }
    }
  };
  walk(srcDir);
  assert.deepEqual(offenders, [], "sin restos del patrón ilegible en ningún componente");

  for (const name of ["components/HomeView.tsx", "chat.tsx"]) {
    const text = readFileSync(join(srcDir, name), "utf8");
    assert.match(text, /style=\{sendButtonStyle\(canSend\)\}/, `${name} usa el estilo compartido`);
    assert.ok(existsSync(join(srcDir, "lib", "send-button.ts")), "el helper compartido existe");
  }
});
