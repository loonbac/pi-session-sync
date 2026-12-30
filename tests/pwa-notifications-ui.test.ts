import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clearToasts,
  dismissToast,
  getToasts,
  pushToast,
  subscribeToasts
} from "../client/src/lib/toast.ts";

const here = dirname(fileURLToPath(import.meta.url));
const clientSource = (rel: string) => readFileSync(join(here, "..", "client", "src", rel), "utf8");

test("toast store enqueues, deduplicates rapid duplicates, caps at 4, and dismisses cleanly", () => {
  clearToasts();
  let notifications = 0;
  const unsubscribe = subscribeToasts(() => {
    notifications += 1;
  });

  try {
    const id1 = pushToast("ya hay una sesión viva en este workspace", "error", 1_000);
    assert.ok(id1.length > 0);
    assert.equal(getToasts()[0]?.message, "Ya hay una sesión viva en este workspace");
    // Identical toast within 1.5s is deduplicated.
    const dup = pushToast("ya hay una sesión viva en este workspace", "error", 1_500);
    assert.equal(dup, id1);
    assert.equal(getToasts().length, 1);
    assert.equal(notifications, 1);

    // Empty/whitespace messages are ignored.
    assert.equal(pushToast("   ", "info", 2_000), "");
    assert.equal(getToasts().length, 1);

    // Stack caps at 4 items (drops oldest).
    pushToast("msg 2", "info", 2_000);
    pushToast("msg 3", "success", 2_100);
    pushToast("msg 4", "error", 2_200);
    const id5 = pushToast("msg 5", "info", 2_300);
    assert.deepEqual(
      getToasts().map((t) => t.message),
      ["Msg 2", "Msg 3", "Msg 4", "Msg 5"]
    );

    dismissToast(id5);
    assert.equal(getToasts().length, 3);
  } finally {
    unsubscribe();
    clearToasts();
  }
});

test("PWA mounts ToastViewport and replaces bare unstyled inline alert paragraphs", () => {
  const main = clientSource("main.tsx");
  const chat = clientSource("chat.tsx");
  const workspaces = clientSource("components/WorkspacesSection.tsx");
  const picker = clientSource("components/WorkspacePicker.tsx");

  assert.match(main, /<ToastViewport\s*\/>/, "main.tsx monta ToastViewport");
  const viewport = clientSource("components/primitives/ToastViewport.tsx");
  const engram = clientSource("components/EngramView.tsx");
  const pluginBanner = clientSource("components/PluginUpdateBanner.tsx");
  const roamCss = clientSource("roam.css");
  const tokensCss = clientSource("tokens.css");
  const motionCss = clientSource("motion.css");
  assert.match(tokensCss, /--ink-3:\s*#666666/, "--ink-3 claro alcanza contraste AA");
  assert.match(tokensCss, /--ink-3:\s*oklch\(68% 0 0\)/, "--ink-3 oscuro alcanza contraste AA");
  assert.doesNotMatch(roamCss + tokensCss, /outline:\s*2px solid var\(--accent\)/, "sin bordes azules de foco en ningún lado");
  assert.match(roamCss, /button:focus-visible,[\s\S]*?background-color:\s*var\(--hover\)/, "el foco de teclado se marca con tinte, sin borde");
  assert.doesNotMatch(motionCss, /transition-duration:\s*0\.01ms/, "reduced-motion no mata el feedback de estado");
  assert.match(motionCss, /transition-duration:\s*80ms/, "reduced-motion acota transiciones a 80ms");
  assert.match(viewport, /size-9 shrink-0/, "el cierre del toast alcanza target táctil usable");
  assert.match(chat, /size-9 items-center justify-center rounded-full/, "quitar imagen adjunta alcanza target táctil usable");
  assert.match(chat, /grid-cols-\[44px_auto_minmax\(0,1fr\)_44px_44px\]/, "adapt: columnas táctiles del composer a 44px en móvil");
  assert.match(chat, /col-start-5 row-start-2 flex size-11 sm:size-7/, "adapt: enviar alcanza 44px en táctil y queda denso en escritorio");
  assert.doesNotMatch(tokensCss, /\.records-table/, "optimize: sin CSS muerto de RecordsTable en tokens.css");
  assert.match(tokensCss, /@keyframes fade-in/, "optimize: fade-in (usado por ThinkingState) sobrevive fuera del bloque records");
  assert.match(roamCss, /\.roam-quota-fill\s*\{[\s\S]*?transition:\s*transform/, "optimize: la barra de cuota anima transform, no width");
  assert.match(chat, /transition:\s*"transform 180ms/, "optimize: el highlight del menú anima transform, no top/height");
  assert.match(main, /lazy\(\(\) => import\("\.\/components\/EngramView"\)\)/, "optimize: EngramView se carga diferido");
  const thinking = clientSource("components/primitives/ThinkingState.tsx");
  assert.doesNotMatch(thinking, /border-l-2/, "polish: blockquote sin acento lateral grueso");
  assert.doesNotMatch(thinking, /transition:\s*"height/, "polish: la línea temporal no anima height");
  assert.doesNotMatch(tokensCss, /\.home-reveal/, "polish: sin CSS muerto .home-reveal en tokens.css");
  assert.match(roamCss, /@media \(pointer: coarse\)[\s\S]*?\.roam-line\s*\{\s*min-height:\s*44px/, "adapt: filas del rail a 44px con puntero grueso");
  assert.match(viewport, /mx-auto/, "ToastViewport se centra arriba en desktop y móvil");
  assert.doesNotMatch(viewport, /sm:right-4/, "ToastViewport no se manda a la esquina derecha");
  assert.match(viewport, /z-\[110\]/, "ToastViewport queda por encima de modales y popovers");
  assert.match(viewport, /bg-\[color-mix\(in_srgb,var\(--red\)/, "los toasts de error usan fondo rojizo");
  assert.match(viewport, /items-center/, "el toast alinea verticalmente ícono, texto y cierre");
  assert.match(viewport, /text-center/, "el texto del toast va centrado");
  assert.match(engram, /<InlineAlert/, "EngramView usa InlineAlert en estado de error");
  assert.match(pluginBanner, /bg-\[color-mix\(in_srgb,var\(--red\)/, "PluginUpdateBanner distingue visualmente el estado error");
  assert.match(main, /pushToast\(STARTING_TIMEOUT_ERROR/, "main.tsx enruta errores de acción a pushToast");
  assert.doesNotMatch(roamCss, /\.roam-session-row/, "sin wrapper de fila: la selección la pinta la propia fila boton");
  assert.match(roamCss, /\.roam-line\.roam-session\.has-lead\s*\{[\s\S]*?grid-template-columns:\s*28px minmax\(0, 1fr\) auto;/, "la columna de metadatos no trunca la edad a 3...");
  assert.match(chat, /\{primaryApproval && \(\s*<div\s+className="relative z-20 h-0 shrink-0"/, "las aprobaciones/preguntas flotan sobre el chat sin empujarlo hacia arriba");
  assert.match(workspaces, /pushToast\(/, "WorkspacesSection envía errores de acción al toast flotante");
  assert.match(workspaces, /<InlineAlert/, "WorkspacesSection usa InlineAlert para errores de contexto");
  assert.match(picker, /<InlineAlert/, "WorkspacePicker usa InlineAlert");
  assert.match(chat, /pushToast\(/, "chat.tsx envía avisos de acción al toast flotante");
  assert.match(chat, /<InlineAlert/, "chat.tsx usa InlineAlert para errores de contexto");

  // Regression guard: no bare unstyled red alert paragraphs left behind.
  for (const [name, src] of [
    ["WorkspacesSection.tsx", workspaces],
    ["WorkspacePicker.tsx", picker],
    ["chat.tsx", chat],
    ["main.tsx", main]
  ] as const) {
    assert.doesNotMatch(
      src,
      /<p\s+role="alert"\s+className="[^"]*text-red"/,
      `${name} no debe dejar párrafos <p role="alert"> sueltos sin tarjeta`
    );
  }
});
