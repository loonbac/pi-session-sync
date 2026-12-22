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

test("motion.css defines cohesive fluid keyframes and spring button feedback with reduced-motion", () => {
  const css = source("motion.css");
  for (const kf of ["surface-enter", "backdrop-fade", "msg-enter", "view-slide-in", "skeleton-shimmer", "icon-pop"]) {
    assert.match(css, new RegExp(`@keyframes ${kf}`), `define @keyframes ${kf}`);
  }
  for (const cls of [".anim-view-enter", ".anim-panel-enter", ".anim-backdrop-enter", ".anim-msg-enter", ".anim-skeleton", ".anim-icon-pop", ".btn-spring", ".btn-row-spring"]) {
    assert.ok(css.includes(cls), `expone utilidad ${cls}`);
  }
  assert.match(css, /\.roam-session:hover \.roam-lead/, "anima el BotIcon al pasar el puntero por la sesión");
  assert.match(css, /prefers-reduced-motion:\s*reduce/, "respeta prefers-reduced-motion");
});

test("chat.tsx shows a loading skeleton and staggers message entrances when opening a session", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /initialLoading/, "rastrea carga inicial de la conversación");
  assert.match(chat, /anim-skeleton/, "muestra skeleton animado mientras carga el hilo");
  assert.match(chat, /anim-msg-enter/, "anima la entrada de los mensajes");
  assert.match(chat, /staggerMs/, "escalona los últimos mensajes al abrir la conversación");
  assert.match(chat, /anim-backdrop-enter/, "anima el fondo de la vista previa de imagen");
  assert.match(chat, /anim-panel-enter/, "anima el panel de la vista previa de imagen");
});

test("interactive buttons and toggles use tactile spring and icon-pop animations", () => {
  assert.match(source("components/ThemeToggle.tsx"), /anim-icon-pop/);
  assert.match(source("components/NotificationToggle.tsx"), /anim-icon-pop/);
  assert.match(source("components/CodeBlock.tsx"), /btn-spring/);
  assert.match(source("components/SubagentsPanel.tsx"), /btn-spring/);
  assert.match(source("components/ToolChips.tsx"), /btn-row-spring/);
  assert.match(source("components/TodoTasks.tsx"), /btn-row-spring/);
  assert.match(source("components/primitives/ApprovalConfirm.tsx"), /anim-panel-enter/);
  assert.match(source("components/primitives/ApprovalConfirm.tsx"), /btn-spring/);
  assert.match(source("components/primitives/ApprovalCard.tsx"), /btn-spring/);
  assert.match(source("components/primitives/ThinkingState.tsx"), /btn-row-spring/);
  assert.match(source("lib/streaming-text.tsx"), /btn-spring/);
  assert.match(source("main.tsx"), /anim-view-enter/);
  assert.match(source("main.tsx"), /anim-panel-enter/);
});
