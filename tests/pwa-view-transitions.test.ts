import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withViewTransition } from "../client/src/lib/view-transition.ts";

const here = dirname(fileURLToPath(import.meta.url));
const clientSource = (rel: string) =>
  readFileSync(join(here, "..", "client", "src", rel), "utf8");

test("withViewTransition runs the update directly when View Transitions are unavailable", () => {
  let ran = 0;
  withViewTransition(() => {
    ran += 1;
  });
  assert.equal(ran, 1, "sin document/startViewTransition el update corre igual");
});

test("View Transition API drives session/view switches and theme, with CSS timing and reduced-motion off", () => {
  const helper = clientSource("lib/view-transition.ts");
  assert.ok(helper.includes("startViewTransition"), "usa document.startViewTransition");
  assert.ok(helper.includes("prefers-reduced-motion: reduce"), "respeta reduced-motion sin transicionar");
  assert.ok(helper.includes("update()"), "fallback directo si la API no existe");

  const main = clientSource("main.tsx");
  assert.ok(main.includes("withViewTransition(() => {"), "setSelectedId transiciona el cambio de sesion/vista");
  assert.ok(main.includes("setMainView((prev) => {"), "el update interno sigue siendo setMainView");
  assert.ok(
    main.includes('withViewTransition(() => setMainView({ kind: "engram" }))'),
    "abrir Engram transiciona"
  );
  assert.ok(
    main.includes('withViewTransition(() => setMainView({ kind: "empty" }))'),
    "volver de Engram transiciona"
  );

  const themeToggle = clientSource("components/ThemeToggle.tsx");
  assert.ok(themeToggle.includes("withViewTransition"), "el toggle de tema transiciona");

  const motion = clientSource("motion.css");
  assert.ok(motion.includes("::view-transition-old(root)"), "cross-fade raiz estilizado (old)");
  assert.ok(motion.includes("::view-transition-new(root)"), "cross-fade raiz estilizado (new)");
  assert.ok(motion.includes("animation-duration: 220ms"), "timing consistente con las curvas de la app");
  assert.ok(helper.includes("vt-origin"), "el helper marca el origen para el revelado circular");
  assert.ok(helper.includes("--vt-x"), "el helper publica el origen en custom properties");
  assert.ok(motion.includes("@keyframes vt-theme-circle"), "el tema se revela en circulo desde el toggle");
  assert.ok(motion.includes("clip-path: circle(max(120vw, 120vh)"), "el circulo cubre toda la pantalla");
  assert.ok(themeToggle.includes("getBoundingClientRect"), "el toggle pasa su centro como origen");
  assert.ok(motion.includes("vt-theme-circle 950ms"), "el circulo de tema dura lo suficiente para notarse");
});

test("chat skeleton reserves real geometry with invisible placeholders and cross-fades in at the root", () => {
  const chat = clientSource("chat.tsx");
  const motion = clientSource("motion.css");
  assert.ok(!chat.includes("vt-skeleton-surface"), "sin elemento nombrado dentro del contenedor con scroll (ghosting)");
  assert.ok(chat.includes("invisible relative"), "el skeleton usa texto invisible que reserva el alto real");
  assert.ok(chat.includes("withViewTransition(applyFresh)"), "la carga inicial aplica el hilo dentro de la transicion raiz");
  assert.ok(!motion.includes("view-transition-name: skeleton-surface"), "sin snapshot nombrado dentro del hilo scrolleable");
  assert.ok(!motion.includes("@keyframes vt-skeleton-reveal"), "sin mascara sobre elemento nombrado scrolleable");
});

test("major actions all run under a view transition: picker open/close and image lightbox", () => {
  const main = clientSource("main.tsx");
  const chat = clientSource("chat.tsx");
  assert.ok(main.includes("withViewTransition(() => setPickerOpen(true))"), "abrir workspace picker transiciona");
  assert.ok(main.includes("withViewTransition(() => setPickerOpen(false))"), "cerrar workspace picker transiciona");
  assert.ok(chat.includes("withViewTransition(() => setPreviewImage(image))"), "abrir imagen transiciona");
  assert.ok(chat.includes("withViewTransition(() => setPreviewImage(null))"), "cerrar imagen transiciona");
});

test("every expandable or navigational surface animates instead of cutting", () => {
  const todos = clientSource("components/TodoTasks.tsx");
  const subagent = clientSource("components/SubagentResultCard.tsx");
  const workspaces = clientSource("components/WorkspacesSection.tsx");
  const engram = clientSource("components/EngramView.tsx");
  const picker = clientSource("components/WorkspacePicker.tsx");
  const approvalCard = clientSource("components/primitives/ApprovalCard.tsx");
  const main = clientSource("main.tsx");
  const chat = clientSource("chat.tsx");
  assert.ok(todos.includes('gridTemplateRows: open ? "1fr" : "0fr"'), "lista de tareas colapsa con grid-rows");
  assert.ok(subagent.includes('gridTemplateRows: open ? "1fr" : "0fr"'), "detalle de subagente colapsa con grid-rows");
  assert.ok(main.includes('gridTemplateRows: collapsed ? "0fr" : "1fr"'), "grupo del sidebar colapsa con grid-rows");
  assert.ok(workspaces.includes("anim-panel-enter mx-2 border-t"), "panel Reanudar entra animado");
  assert.ok(engram.includes("anim-view-enter mx-auto flex w-full max-w-3xl"), "rutas de Engram re-entran animadas");
  assert.ok(chat.includes('key={activeMenu} className="anim-panel-enter relative"'), "contenido de menus del composer se anima al cambiar");
  assert.ok(picker.includes("key={listing?.path"), "listado del picker re-entra animado por carpeta");
  assert.ok(approvalCard.includes("anim-panel-enter btn-spring mx-auto block"), "pill Abrir la pregunta entra animada");
  assert.ok(main.includes("withViewTransition(() => {\n      setTokenDraft"), "gate de token a app transiciona");
});

test("every loading surface has a skeleton instead of plain loading text", () => {
  const workspaces = clientSource("components/WorkspacesSection.tsx");
  const chat = clientSource("chat.tsx");
  const picker = clientSource("components/WorkspacePicker.tsx");
  const engram = clientSource("components/EngramView.tsx");
  assert.ok(workspaces.includes("anim-skeleton absolute inset-0"), "workspaces/sesiones previas con skeleton");
  assert.ok(!workspaces.includes("Cargando workspaces…"), "sin texto suelto Cargando workspaces");
  assert.ok(!workspaces.includes("Cargando sesiones previas…"), "sin texto suelto Cargando sesiones previas");
  assert.ok(chat.includes("anim-skeleton absolute inset-0"), "chat con skeleton de hilo y de sesiones previas");
  assert.ok(!chat.includes("Cargando sesiones anteriores…"), "sin texto suelto Cargando sesiones anteriores");
  assert.ok(picker.includes("anim-skeleton absolute inset-0"), "picker con skeleton de carpetas");
  assert.ok(!picker.includes("Cargando carpetas…"), "sin texto suelto Cargando carpetas");
  assert.ok(engram.includes("anim-skeleton absolute inset-0"), "Engram con skeleton en las tres cargas");
  assert.ok(!engram.includes("Cargando memorias…"), "sin texto suelto Cargando memorias");
  assert.ok(!engram.includes("Cargando memoria…"), "sin texto suelto Cargando memoria");
  assert.ok(engram.includes("ProjectRowSkeleton"), "skeleton de overview espeja filas de proyecto reales");
  assert.ok(engram.includes("RecentRowSkeleton"), "skeleton de overview espeja filas de recientes reales");
  assert.ok(engram.includes("Buscar memorias…"), "skeleton incluye la barra de búsqueda real del overview");
  assert.ok(workspaces.includes("size-11 shrink-0"), "skeleton de workspace espeja sus dos botones de acción");
  assert.ok(picker.includes("invisible relative shrink-0 rounded-full"), "skeleton del picker espeja el badge git");
});

test("boot entrance: skeleton screen until first aggregate, then staggered rail cascade", () => {
  const main = clientSource("main.tsx");
  const roamCss = clientSource("roam.css");
  assert.ok(main.includes("BootSkeletonScreen"), "pantalla de entrada con skeleton del shell real");
  assert.ok(main.includes("Cargando Ressy-Agents"), "la entrada anuncia la carga en curso");
  assert.ok(main.includes("if (!bootReady)"), "la pantalla de boot cubre hasta el primer agregado (el gate de token retorna antes)");
  assert.ok(roamCss.includes("surface-enter 280ms cubic-bezier(0.23, 1, 0.32, 1) 40ms backwards"), "acciones del rail entran en cascada");
  assert.ok(roamCss.includes("surface-enter 280ms cubic-bezier(0.23, 1, 0.32, 1) 120ms backwards"), "sección Workspaces entra después");
  assert.ok(roamCss.includes("surface-enter 280ms cubic-bezier(0.23, 1, 0.32, 1) 180ms backwards"), "cuotas entran últimas en la cascada");
});

test("left rail shares one inset grid: actions padded, Workspaces section spaced and aligned", () => {
  const roamCss = clientSource("roam.css");
  const workspaces = clientSource("components/WorkspacesSection.tsx");
  assert.ok(roamCss.includes("padding: 6px 10px 2px"), "acciones del rail con gutter propio, sin sangrar a los bordes");
  assert.ok(workspaces.includes('className="roam-section mt-3 px-2.5 pb-2"'), "sección Workspaces con aire arriba y mismo inset que las tarjetas");
  assert.ok(!workspaces.includes('roam-section-title px-0'), "título sin override que lo corre del eje de íconos");
  assert.ok(!workspaces.includes('roam-section-title px-1'), "título alineado a la columna de íconos (padding base 14px)");
});

test("workspace grip handle drags to reorder without triggering hold-to-delete", () => {
  const workspaces = clientSource("components/WorkspacesSection.tsx");
  assert.ok(workspaces.includes("Reordenar workspace"), "grip accesible a la izquierda de la carpeta");
  assert.ok(workspaces.includes("touch-none"), "el grip no scrollea la página al arrastrar (touch)");
  assert.ok(workspaces.includes('fetch("./workspaces/reorder"'), "el nuevo orden se persiste en el daemon");
  assert.ok(workspaces.includes("cursor-grab"), "el grip anuncia arrastre");
  assert.ok(workspaces.indexOf("Reordenar workspace") < workspaces.indexOf("<HoldButton"), "el grip va antes del botón de mantener para borrar");
  assert.ok(workspaces.includes('viewBox="0 0 10 15"'), "el glyph del grip es chico (el target sigue siendo 44px)");
  assert.ok(workspaces.includes('position: "fixed"'), "la tarjeta arrastrada sale del flujo y sigue al puntero");
  assert.ok(workspaces.includes("targetOthers"), "el hueco destino se calcula entre las demás tarjetas");
  assert.ok(!workspaces.includes("translateY(${dragOffsetY}px)"), "sin transform que desincronice el offset del slot");
  assert.ok(workspaces.includes("max-w-56"), "carpeta+título centrados en el espacio entre grip y acciones");
  assert.ok(workspaces.includes("apply the new order locally in the same tick"), "el drop aplica el orden optimista en el mismo tick, sin flashback async");
  assert.ok(workspaces.includes('window.addEventListener("pointermove"'), "el arrastre escucha en window: sobrevive al reordenamiento del DOM");
  assert.ok(!workspaces.includes("onPointerMove={gripPointerMove}"), "sin depender de pointer capture sobre el grip (se perdía al reordenar)");
  assert.ok(workspaces.includes("flipPrevRef"), "las hermanas se deslizan con FLIP al reordenar en vivo");
  assert.ok(workspaces.includes("translateY(${dy}px)"), "FLIP invierte el delta antes de animarlo a cero");
  assert.ok(workspaces.includes('transform: "scale(1.02)"'), "la tarjeta agarrada se eleva con micro-escala");
});

test("actions feel instant: optimistic resume/close and immediate compact/reload feedback", () => {
  const main = clientSource("main.tsx");
  const chat = clientSource("chat.tsx");
  const resumeSegment = main.slice(main.indexOf("const resumeFromEmptySession"));
  assert.ok(
    resumeSegment.indexOf("beginOptimisticSession(target.sessionId") <
      resumeSegment.indexOf('fetch("./sessions/stop"'),
    "reanudar desde el chat vacío cambia de vista antes del stop/start en segundo plano"
  );
  const closeSegment = main.slice(
    main.indexOf("const closeManagedSession"),
    main.indexOf("const resumeFromEmptySession")
  );
  assert.ok(
    closeSegment.indexOf("setSelectedId((current)") < closeSegment.indexOf('fetch("./sessions/stop"'),
    "cerrar una sesión deselecciona al instante, sin esperar el stop"
  );
  assert.ok(chat.includes('setCommandNotice("Compactando…")'), "compact avisa al instante");
  assert.ok(chat.includes('setCommandNotice("Recargando sesión…")'), "reload avisa al instante");
});
