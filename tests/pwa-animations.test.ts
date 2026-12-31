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

test("every interactive control gets a movement baseline even without a utility class", () => {
  const css = source("motion.css");
  assert.match(css, /button,\s*\na,\s*\nsummary,/, "la línea base cubre button/a/summary/[role=button]");
  assert.match(css, /button:active:not\(:disabled\)[\s\S]*transform:\s*scale\(0\.96\)/, "todo botón responde al toque con un resorte");
  assert.match(css, /transition:\s*\n?\s*transform 140ms/, "todo control transiciona transform");
  assert.match(css, /button:focus-visible[\s\S]*?outline:\s*none/, "tabular no pinta un anillo azul en las opciones");
  assert.ok(!/outline:\s*2px solid var\(--accent/.test(css), "sin outline azul de foco en la línea base");
});

test("motion.css defines session-enter and plus-starting animations for a fluid session start", () => {
  const css = source("motion.css");
  assert.match(css, /@keyframes session-enter\s*\{[\s\S]*?filter:\s*blur\(2px\)[\s\S]*?filter:\s*blur\(0\)/, "session-enter entra desde blur y escala sutil");
  assert.match(css, /\.anim-session-enter\s*\{[^}]*animation:\s*session-enter/, "expone la utilidad anim-session-enter");
  assert.match(css, /\.workspace-sessions\s*\{[^}]*animation:\s*session-enter/, "las sesiones dentro del workspace entran con session-enter");
  assert.match(css, /\.workspace-sessions \.roam-session\s*\{[^}]*animation:\s*session-enter/, "cada fila nueva entra sin remontar el resto");
  assert.match(css, /@keyframes plus-starting/, "el botón + tiene animación de arranque");
  assert.match(css, /\.anim-plus-starting\s*\{[^}]*animation:\s*plus-starting/, "expone anim-plus-starting");
  assert.match(css, /\.anim-chat-enter\s*\{[^}]*animation:\s*session-enter/, "el chat de escritorio entra con session-enter");
});

test("chat.tsx uses BotIcon and an animated surface while connecting, and desktop entrance is wired", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /import BotIcon from "\.\/components\/BotIcon"/, "importa BotIcon para la superficie de conexión");
  assert.match(chat, /anim-chat-enter/, "aplica la entrada sutil al contenedor del chat");
});

test("container entrance animations release transform/filter (fill-mode backwards) so fixed popovers align to the viewport", () => {
  const css = source("motion.css");
  assert.match(
    css,
    /\.anim-chat-enter\s*\{[^}]*animation:[^;]*\bbackwards;/,
    "anim-chat-enter usa backwards para no retener transform/filter ni desalinear popovers fixed (selector de modelo)"
  );
  assert.match(
    css,
    /\.anim-view-enter\s*\{[^}]*animation:[^;]*\bbackwards;/,
    "anim-view-enter usa backwards para liberar el containing block de fixed tras la entrada"
  );
});

test("chat.tsx restores a seen session instantly from cache instead of reloading from zero", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /const sessionViewCache = new Map/, "per-session view cache");
  assert.match(chat, /readSessionView\(sessionId\)/, "mount reads the cached view");
  assert.match(
    chat,
    /setInitialLoading\(false\)[\s\S]{0,300}void load\(false\)/,
    "cached return skips the skeleton and fetches only the tail since the cursor"
  );
  assert.match(chat, /writeSessionView\(sessionId, \{/, "the rendered view is persisted per session");
});
