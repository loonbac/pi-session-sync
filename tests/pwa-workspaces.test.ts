import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  folderLabel,
  foldersUrl,
  isCurrentFolderGit,
  normalizeFolderListing,
  normalizeFolderPath,
  parentFolderPath,
  rememberGitFlags,
  workspaceNameFromPath,
  type FolderListing
} from "../client/src/lib/folders.ts";
import {
  describeCallFailure,
  errorFieldFromBody,
  formatWorkspaceSessionDate,
  isSessionAlreadyOpen,
  normalizeWorkspace,
  normalizeWorkspacePath,
  normalizeWorkspaceSessions,
  normalizeWorkspaces,
  partitionSessionsByWorkspaces
} from "../client/src/lib/workspaces.ts";

const clientDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(clientDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

// ---------------------------------------------------------------------------
// Pure helpers: folders.ts
// ---------------------------------------------------------------------------

test("normalizeFolderPath trims trailing slashes and keeps root", () => {
  assert.equal(normalizeFolderPath("/home/loon/Proyectos/"), "/home/loon/Proyectos");
  assert.equal(normalizeFolderPath("/"), "/");
  assert.equal(normalizeFolderPath("  /a/b//  "), "/a/b");
  assert.equal(normalizeFolderPath(""), "");
});

test("folderLabel and workspaceNameFromPath return the last path segment", () => {
  assert.equal(folderLabel("/home/loon/Proyectos/demo"), "demo");
  assert.equal(workspaceNameFromPath("/home/loon/Proyectos/demo/"), "demo");
  assert.equal(folderLabel("/"), "/");
  assert.equal(workspaceNameFromPath(""), "");
});

test("normalizeFolderListing keeps valid entries and normalizes paths", () => {
  const listing = normalizeFolderListing({
    path: "/home/loon/",
    parent: "/home/",
    entries: [
      { name: "repo", path: "/home/loon/repo/", isGit: true },
      { name: "docs", path: "/home/loon/docs", isGit: false },
      { name: 4 as unknown as string, path: "/x", isGit: false }
    ]
  });
  assert.equal(listing.path, "/home/loon");
  assert.equal(listing.parent, "/home");
  assert.deepEqual(listing.entries, [
    { name: "repo", path: "/home/loon/repo", isGit: true },
    { name: "docs", path: "/home/loon/docs", isGit: false }
  ]);
});

test("foldersUrl omits path at the server default and encodes absolute paths", () => {
  assert.equal(foldersUrl(null), "./folders");
  assert.equal(foldersUrl(""), "./folders");
  assert.equal(foldersUrl("/home/loon/Proyectos/demo"), "./folders?path=%2Fhome%2Floon%2FProyectos%2Fdemo");
});

test("isCurrentFolderGit uses the listing flag, remembered flags, or a self entry", () => {
  const base = normalizeFolderListing({
    path: "/home/loon/repo",
    parent: "/home/loon",
    entries: [{ name: "sub", path: "/home/loon/repo/sub", isGit: false }],
    isGit: true
  });
  assert.equal(isCurrentFolderGit(base), true);

  const notGit = normalizeFolderListing({
    path: "/home/loon/docs",
    parent: "/home/loon",
    entries: []
  });
  assert.equal(isCurrentFolderGit(notGit), false);

  const remembered = rememberGitFlags({}, [{ name: "repo", path: "/home/loon/repo/", isGit: true }]);
  assert.equal(remembered["/home/loon/repo"], true);
  assert.equal(isCurrentFolderGit(notGit, { "/home/loon/docs": false }), false);
  assert.equal(
    isCurrentFolderGit(
      normalizeFolderListing({ path: "/home/loon/repo", parent: "/home/loon", entries: [] }),
      remembered
    ),
    true
  );

  const selfEntry = normalizeFolderListing({
    path: "/home/loon/repo",
    parent: "/home/loon",
    entries: [{ name: "repo", path: "/home/loon/repo", isGit: true }]
  });
  assert.equal(isCurrentFolderGit(selfEntry), true);
  assert.equal(isCurrentFolderGit(null), false);
});

test("parentFolderPath returns null at the root and the parent otherwise", () => {
  const root: FolderListing = { path: "/home/loon", parent: null, entries: [] };
  const child: FolderListing = { path: "/home/loon/repo", parent: "/home/loon/", entries: [] };
  assert.equal(parentFolderPath(root), null);
  assert.equal(parentFolderPath(child), "/home/loon");
  assert.equal(parentFolderPath(null), null);
});

// ---------------------------------------------------------------------------
// Pure helpers: workspaces.ts
// ---------------------------------------------------------------------------

test("normalizeWorkspaces filters invalid entries and orders by createdAt", () => {
  const list = normalizeWorkspaces([
    { id: "b", name: "Beta", path: "/w/beta", createdAt: 20 },
    { id: "a", name: "", path: "/w/alfa/", createdAt: 10 },
    { id: "bad", path: 5 }
  ]);
  assert.deepEqual(list, [
    { id: "a", name: "alfa", path: "/w/alfa/", createdAt: 10 },
    { id: "b", name: "Beta", path: "/w/beta", createdAt: 20 }
  ]);
});

test("normalizeWorkspaces preserves the daemon display order over createdAt", () => {
  const list = normalizeWorkspaces([
    { id: "a", name: "Alfa", path: "/w/alfa", createdAt: 10, order: 2 },
    { id: "b", name: "Beta", path: "/w/beta", createdAt: 20, order: 0 },
    { id: "c", name: "Gamma", path: "/w/gamma", createdAt: 30, order: 1 }
  ]);
  assert.deepEqual(list.map((w) => w.id), ["b", "c", "a"], "el order del servidor manda sobre createdAt");
  assert.equal(list[0].order, 0);
});

test("normalizeWorkspace fills missing fields from the chosen folder", () => {
  const full = normalizeWorkspace(
    { id: "w1", name: "Demo", path: "/w/demo", createdAt: 5 },
    "fallback",
    "/w/demo"
  );
  assert.deepEqual(full, { id: "w1", name: "Demo", path: "/w/demo", createdAt: 5 });
  const empty = normalizeWorkspace({}, "fallback", "/w/demo/");
  assert.deepEqual(empty, { id: "/w/demo/", name: "demo", path: "/w/demo/", createdAt: 0 });
});

test("normalizeWorkspaceSessions keeps name, updatedAt and preview", () => {
  const sessions = normalizeWorkspaceSessions([
    { sessionId: "s1", name: "Charla", updatedAt: 1000, preview: "hola" },
    { sessionId: "", name: "x", updatedAt: 2, preview: "" },
    { sessionId: "s2", updatedAt: "bad", preview: 7 }
  ]);
  assert.deepEqual(sessions, [
    { sessionId: "s1", name: "Charla", updatedAt: 1000, preview: "hola" },
    { sessionId: "s2", name: "s2", updatedAt: 0, preview: "" }
  ]);
});

test("formatWorkspaceSessionDate renders relative labels for ms and seconds", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatWorkspaceSessionDate(now - 5_000, now), "ahora");
  assert.equal(formatWorkspaceSessionDate(now - 5 * 60_000, now), "hace 5m");
  assert.equal(formatWorkspaceSessionDate((now - 3 * 3_600_000) / 1000, now), "hace 3h");
  assert.equal(formatWorkspaceSessionDate(now - 2 * 86_400_000, now), "hace 2d");
  assert.equal(formatWorkspaceSessionDate(0, now), "");
  assert.equal(formatWorkspaceSessionDate(Number.NaN, now), "");
});

test("normalizeWorkspacePath trims spaces, strips trailing slashes and preserves root", () => {
  assert.equal(normalizeWorkspacePath("/home/loon/Proyectos/port/"), "/home/loon/Proyectos/port");
  assert.equal(normalizeWorkspacePath("  /home/loon/Proyectos/port//  "), "/home/loon/Proyectos/port");
  assert.equal(normalizeWorkspacePath("/"), "/");
  assert.equal(normalizeWorkspacePath(""), "");
  assert.equal(normalizeWorkspacePath(null), "");
});

test("partitionSessionsByWorkspaces groups by normalized path, orders sessions and keeps unmatched", () => {
  const workspaces = [
    { id: "w1", name: "port", path: "/home/loon/Proyectos/port/", createdAt: 1 },
    { id: "w2", name: "vacio", path: "/home/loon/Proyectos/vacio", createdAt: 2 }
  ];
  const sessions = [
    { sessionId: "late", cwd: "/home/loon/Proyectos/port", startedAt: 300 },
    { sessionId: "early", cwd: "  /home/loon/Proyectos/port/  ", startedAt: 100 },
    { sessionId: "mid", cwd: "/home/loon/Proyectos/port", startedAt: 200 },
    { sessionId: "outside", cwd: "/home/loon/Proyectos/otro", startedAt: 150 },
    { sessionId: "nested", cwd: "/home/loon/Proyectos/port/sub", startedAt: 120 }
  ];
  const { byWorkspace, unmatched } = partitionSessionsByWorkspaces(workspaces, sessions);
  assert.deepEqual(
    byWorkspace.map((entry) => ({
      id: entry.workspace.id,
      sessions: entry.sessions.map((session) => session.sessionId)
    })),
    [
      { id: "w1", sessions: ["early", "mid", "late"] },
      { id: "w2", sessions: [] }
    ]
  );
  assert.deepEqual(unmatched.map((session) => session.sessionId), ["outside", "nested"]);
});

test("describeCallFailure and errorFieldFromBody explain daemon rejections", () => {
  assert.match(describeCallFailure(409, "conflicto"), /sesión viva/i);
  assert.match(describeCallFailure(403, "x"), /permitida/i);
  assert.equal(describeCallFailure(400, "no es carpeta git"), "no es carpeta git");
  assert.match(describeCallFailure(500, "falló"), /http 500/);
  assert.equal(errorFieldFromBody({ error: "  not_git " }), "not_git");
  assert.equal(errorFieldFromBody("plain"), "");
});

// ---------------------------------------------------------------------------
// Structural markers: UI wiring
// ---------------------------------------------------------------------------

test("main.tsx exposes the «Nuevo workspace» button and mounts the workspace surfaces", () => {
  const main = source("main.tsx");
  assert.match(main, /WorkspacePicker/, "importa el selector de carpetas");
  assert.match(main, /WorkspacesSection/, "importa la sección de workspaces");
  assert.match(main, /onNewWorkspace=\{\(\) => withViewTransition\(\(\) => setPickerOpen\(true\)\)\}/, "el chip de Inicio abre el selector");
  assert.match(source("components/HomeView.tsx"), /Nuevo workspace/, "botón visible en Inicio con nombre accesible exacto");
  assert.match(main, /useState.*workspace|workspacesOpen|pickerOpen/s, "estado para abrir el selector");
});

test("main.tsx selects the returned session id and refreshes ./sessions after a start", () => {
  const main = source("main.tsx");
  assert.match(main, /setSelectedId\(/, "selecciona la sesión recién arrancada");
  assert.match(main, /onStarted/, "conecta el arranque de sesión con la lista");
  assert.match(main, /refresh\(/, "refresca la lista de sesiones");
});

test("main.tsx empty state keeps the pinned title and points to workspace + session, without token", () => {
  const main = source("main.tsx");
  assert.match(main, /Sin sesiones publicando/, "conserva el título fijado");
  assert.match(main, /workspace/i, "guía a crear un workspace");
  assert.match(main, /sesión/i, "guía a iniciar una sesión");
  const emptyState = main.match(/Sin sesiones publicando<\/h2>[\s\S]*?<\/p>/);
  assert.ok(emptyState, "el estado vacío está presente");
  assert.ok(!/token/i.test(emptyState[0]), "sin mencionar token");
});

test("WorkspacePicker modal uses authHeaders for ./folders and ./workspaces and supports Escape + Subir", () => {
  const picker = source("components/WorkspacePicker.tsx");
  assert.match(picker, /\.\/folders/, "lista carpetas del daemon");
  assert.match(picker, /authHeaders\(/, "autentica el listado de carpetas");
  assert.match(picker, /\.\/workspaces/, "crea el workspace");
  assert.match(picker, /authHeaders\(/, "autentica la creación del workspace");
  assert.match(picker, /isGit/, "muestra la marca git");
  assert.match(picker, /Subir/, "acción para subir al padre");
  assert.match(picker, /Crear workspace/, "acción para confirmar");
  assert.ok(
    (picker.match(/authHeaders\(/g) ?? []).length >= 2,
    "cada fetch del picker (./folders y ./workspaces) lleva authHeaders"
  );
  assert.match(picker, /Escape/, "Escape cierra el modal");
  assert.match(picker, /role="dialog"/, "el modal es un diálogo accesible");
  assert.match(picker, /aria-modal="true"/, "el modal se declara modal");
  assert.match(picker, /role="alert"/, "errores inline con role alert");
});

test("WorkspacesSection lists workspaces with Nueva sesión and Reanudar", () => {
  const section = source("components/WorkspacesSection.tsx");
  assert.match(section, /\.\/workspaces/, "consulta GET ./workspaces");
  assert.ok(
    (section.match(/authHeaders\(/g) ?? []).length >= 3,
    "cada fetch (lista, sesiones previas y start) lleva authHeaders"
  );
  assert.match(section, /Nueva sesión/, "acción de sesión nueva");
  assert.match(section, /Reanudar/, "acción de reanudar");
  assert.match(
    section,
    /aria-label=\{`Nueva sesión en \$\{workspace\.name\}`\}/,
    "la acción de sesión nueva es un icono con nombre accesible"
  );
  assert.match(
    section,
    /aria-label=\{`Reanudar sesión en \$\{workspace\.name\}`\}/,
    "la acción de reanudar es un icono con nombre accesible"
  );
  assert.ok(
    !/flex-1 items-center justify-center rounded-control bg-accent/.test(section),
    "la card del workspace es una fila compacta, sin botones grandes de texto"
  );
  assert.match(section, /\.\/sessions\/start/, "llama a POST ./sessions/start");
  assert.match(section, /resumeSessionId/, "pasa resumeSessionId al reanudar");
  assert.match(section, /updatedAt/, "muestra la fecha de las sesiones previas");
  assert.match(section, /preview/, "muestra el preview de las sesiones previas");
  assert.match(section, /role="alert"/, "errores inline con role alert");
});

test("WorkspacesSection renders active sessions inside the workspace card with TaskRows and selection", () => {
  const section = source("components/WorkspacesSection.tsx");
  assert.match(section, /import TaskRows[\s\S]*from "\.\/primitives\/TaskRows"/, "usa TaskRows para las sesiones activas");
  assert.match(section, /className="workspace-sessions border-t border-line"/, "las sesiones se separan con una hairline dentro de la card");
  assert.match(section, /<TaskRows[\s\S]*rows=\{rows\}/, "pasa las filas de sesiones dentro de la card del workspace");
  assert.match(section, /<TaskRows[\s\S]*selectedKey=\{selectedId\}/, "conserva selectedKey");
  assert.match(section, /<TaskRows[\s\S]*onSelectSession\?\.\(key\)/, "seleccionar una sesión no dispara el HoldButton");
  assert.match(section, /onWorkspacesChangeRef\.current\?\.\(workspaces\)/, "el fetch de workspaces comparte la lista con la app");
});

test("main.tsx partitions sessions by workspaces so a workspace is not duplicated in roam-browse", () => {
  const main = source("main.tsx");
  assert.match(main, /import \{[\s\S]*?\bpartitionSessionsByWorkspaces\b/, "usa el reparto puro");
  assert.match(main, /partitionSessionsByWorkspaces<SessionSnapshot>\(\s*workspaces,\s*allSessions\s*\)/, "reparte todas las sesiones por workspace (sin buscador)");
  assert.match(main, /unmatched: unmatchedSessions/, "las no emparejadas siguen en roam-browse");
  assert.match(main, /sortGroupsByOpenTime\([\s\S]*groupByProject\(unmatchedSessions\.filter\(/, "agrupa solo las sesiones no emparejadas visibles");
  assert.match(main, /rowsByWorkspace=\{rowsByWorkspace\}/, "pasa las filas ya formateadas a WorkspacesSection");
  assert.match(main, /hasAnySessions = allSessions\.some\(\(session\) => !isHomeAgentSession\(session\)\)/, "distingue cero sesiones de sesiones dentro de workspaces (sin contar al agente de Inicio)");
  assert.doesNotMatch(main, /showSearchEmpty/, "sin rama de búsqueda vacía");
  assert.match(main, /className="roam-line has-fold"/, "los grupos sin workspace conservan el plegado");
});

test("el rail no repite un botón Actualizar: las sesiones ya se refrescan solas", () => {
  const main = source("main.tsx");
  assert.ok(
    !/roam-name">Actualizar</.test(main),
    "sin botón Actualizar en el rail (la lista se refresca por polling y SSE)"
  );
  assert.match(main, /Nueva versión lista — Actualizar/, "se conserva el aviso de versión nueva");
});

test("slow hold con el HoldButton copiado de evilbuttons (2.5 s, relleno y knockout)", () => {
  const section = source("components/WorkspacesSection.tsx");
  assert.match(section, /const HOLD_DELAY_MS = 700;/, "espera mínima de 700 ms antes de iniciar el borrado");
  assert.match(section, /const HOLD_MS = 2500;/, "mantener 2.5 s antes de borrar (slow hold)");
  assert.match(section, /const RESET_AFTER_MS = 1400;/, "estado de éxito de 1.4 s antes de colapsar");
  assert.match(section, /import HoldButton from "\.\/atoms\/HoldButton"/, "usa el HoldButton local");
  assert.match(section, /<HoldButton[\s\S]*holdDelay=\{HOLD_DELAY_MS\}/, "pasa la espera mínima antes de activar el hold");
  assert.match(section, /<HoldButton[\s\S]*duration=\{HOLD_MS\}/, "pasa la duración del slow hold");
  assert.match(section, /holdingLabel=\{HOLD_LABEL\}/, "etiqueta mientras se mantiene");
  assert.match(section, /successLabel=\{SUCCESS_LABEL\}/, "etiqueta de éxito");
  assert.match(section, /leading=\{/, "el icono de carpeta va dentro del HoldButton (el relleno arranca desde la izquierda)");
  assert.match(section, /onConfirm=\{\(\) => void confirmDelete\(workspace\)\}/, "confirmar borra el workspace");
  assert.match(section, /method: "DELETE"/, "borra con DELETE ./workspaces/:id");

  const hold = source("components/atoms/HoldButton.tsx");
  assert.match(hold, /requestAnimationFrame\(tick\)/, "el relleno avanza con requestAnimationFrame");
  assert.match(hold, /const DRAIN_MS = 260;/, "vacía el relleno al soltar antes");
  assert.match(hold, /data-state=\{state\}/, "expone el estado para el estilo de la fila");
  assert.match(hold, /onLostPointerCapture=\{cancelHold\}/, "soltar fuera también aborta");
  assert.match(hold, /animate\?\./, "sacude el botón al abortar");
  assert.match(hold, /e\.key === " " \|\| e\.key === "Enter"/, "Espacio o Enter mantienen desde teclado");
  assert.match(hold, /bg-red/, "relleno rojo");
  assert.match(hold, /text-white/, "etiqueta knockout invertida dentro del relleno");
  assert.match(hold, /workspace-hold-fill/, "el relleno lleva una clase propia para forzar el icono blanco");
  assert.match(
    hold,
    /style=\{\{ color: "var\(--ink\)" \}\}/,
    "la etiqueta base usa --ink (blanca en modo oscuro), no una herencia negra"
  );

  assert.match(section, /workspace-actions/, "los dos iconos van en su propio grupo");
  assert.ok(
    !/focus-visible:ring-2/.test(hold),
    "sin anillo azul de foco en el HoldButton (el foco por teclado conserva el outline global)"
  );

  const css = source("motion.css");
  assert.match(
    css,
    /\.workspace-row:has\(\[data-state="holding"\]\) \.workspace-actions\s*\{[^}]*display:\s*none/,
    "mientras se mantiene, los iconos se ocultan y el botón ocupa la fila"
  );
  assert.match(
    css,
    /button\[data-state="holding"\]:focus-visible\s*\{[^}]*outline:\s*none/,
    "sin anillo de foco mientras se mantiene presionado"
  );
  assert.match(css, /@keyframes workspace-shake/, "animación de temblor");
  assert.match(css, /\.workspace-row:has\(\[data-state="holding"\]\)\s*\{[^}]*animation:\s*workspace-shake/, "la fila tiembla mientras se mantiene");
  assert.match(css, /\.workspace-row:has\(\[data-state="holding"\]\)\s*\{[^}]*rgb\(220 38 38/, "la fila se pinta en rojo mientras se mantiene");
  assert.match(css, /\.workspace-row:has\(\[data-state="success"\]\)/, "estado de éxito en verde");
  assert.match(css, /@keyframes workspace-collapse/, "colapso al desaparecer");
  assert.match(css, /prefers-reduced-motion[\s\S]*workspace-row:has/, "respeta reduced motion");
  assert.match(
    css,
    /\.workspace-hold-fill \.roam-lead\s*\{[^}]*color:\s*#ffffff/,
    "el icono de carpeta dentro del relleno también se pinta blanco"
  );
  assert.match(
    css,
    /\.workspace-row:has\(\[data-state="holding"\]\) button\s*\{[^}]*border-radius:\s*0/,
    "sin radio propio mientras se mantiene: el relleno arranca en el borde de la fila"
  );
  assert.match(
    css,
    /\.workspace-row:has\(\[data-state="holding"\]\) > div\s*\{[^}]*padding-left:\s*0/,
    "el padding de la fila se anula mientras se mantiene para que no quede franja oscura a la izquierda"
  );
  assert.match(
    css,
    /\.workspace-row:has\(\[data-state="holding"\]\)\s*\{[^}]*border-width:\s*0[^}]*overflow:\s*hidden[^}]*box-shadow:\s*0 0 0 1px/,
    "la fila quita su borde y recorta el relleno con su propio radio"
  );
  assert.match(
    css,
    /\.workspace-row button\[data-state="holding"\]:active,[\s\S]*?\{[^}]*transform:\s*none/,
    "el botón no se encoge al presionarlo: el relleno toca los bordes de la fila"
  );
  assert.match(
    css,
    /\.workspace-row:has\(\[data-state="holding"\]\) \.workspace-hold-fill\s*\{[^}]*left:\s*0[^}]*border-radius:\s*0/,
    "el relleno arranca en el borde de la fila sin radio propio"
  );
});

test("WorkspacesSection hands the workspace to onStarted and removes the layout-jumping starting text", () => {
  const section = source("components/WorkspacesSection.tsx");
  assert.match(
    section,
    /onStarted:\s*\(sessionId:\s*string,\s*workspace\?:\s*Workspace,\s*displayName\?:\s*string\)\s*=>\s*void/,
    "onStarted recibe también el workspace para la sesión optimista"
  );
  assert.match(
    section,
    /onStarted\(result\.sessionId,\s*workspace,\s*displayName\)/,
    "pasa el workspace elegido al arrancar"
  );
  assert.doesNotMatch(section, /Iniciando sesión…/, "sin línea que aparezca y desaparezca saltando el layout");
  assert.match(section, /anim-plus-starting/, "el icono + anima mientras arranca la sesión");
});

test("main.tsx creates an optimistic starting session immediately and hands off seamlessly", () => {
  const main = source("main.tsx");
  assert.match(main, /startingSessions/, "mantiene sesiones optimistas en arranque");
  assert.match(main, /activity:\s*"starting"/, "la sesión optimista arranca con actividad starting");
  assert.match(main, /conectando…/, "la fila muestra conectando… mientras pi arranca");
  assert.match(main, /setSelectedId\(sessionId\)/, "abre el chat al instante sin esperar al publish");
  assert.match(main, /la sesión no llegó a conectarse con pi — intenta de nuevo/, "timeout de seguridad con mensaje claro");
  assert.match(main, /30_000/, "el timeout de seguridad es de 30 segundos");
  assert.match(
    main,
    /Object\.values\(startingSessions\)\.filter\(\(pending\) => !sessions\.some\(\(live\) => live\.sessionId === pending\.sessionId\)\)/,
    "fusiona optimistas con vivas sin duplicar por sessionId"
  );
  assert.match(main, /onStarted=\{\(sessionId,\s*workspace,\s*displayName\)\s*=>/, "usa el workspace recibido en onStarted");
});

test("isSessionAlreadyOpen and describeCallFailure guard against resuming already-open sessions", () => {
  assert.equal(isSessionAlreadyOpen("s1", ["s1", "s2"]), true);
  assert.equal(isSessionAlreadyOpen("s3", ["s1", "s2"]), false);
  assert.equal(isSessionAlreadyOpen("s2", new Set(["s2"])), true);
  assert.match(describeCallFailure(409, "fallback", "already_open"), /ya está abierta/i);

  const section = source("components/WorkspacesSection.tsx");
  assert.match(section, /openSessionIds/, "WorkspacesSection recibe los sessionIds abiertos");
  assert.match(section, /isSessionAlreadyOpen/, "bloquea sesiones previas que ya están abiertas");
  assert.match(section, /Abierta/, "marca las sesiones que ya están abiertas");
});

test("unmatched CLI groups share the same bordered workspace card design and only managed sessions are closable", () => {
  assert.match(describeCallFailure(403, "fallback", "not_managed"), /fuera de la web/i);
  assert.match(describeCallFailure(400, "fallback", "session_live"), /sesión abierta/i);

  const main = source("main.tsx");
  assert.match(main, /className="workspace-row rounded-\[10px\] border border-line bg-surface"/, "los grupos externos usan la misma tarjeta con borde que WorkspacesSection");
  assert.match(main, /className="workspace-sessions border-t border-line"/, "las sesiones externas van dentro de workspace-sessions igual que port");
  assert.match(main, /closable:\s*session\.managed === true/, "solo las sesiones controladas por la web son cerrables");
  assert.match(main, /onCloseSession=\{closeManagedSession\}/, "WorkspacesSection recibe el cierre de sesiones controladas por la web");
  assert.match(main, /onCloseRow=\{closeManagedSession\}/, "TaskRows en grupos externos recibe el cierre solo para filas closable");

  const taskRows = source("components/primitives/TaskRows.tsx");
  assert.match(taskRows, /closable\?:\s*boolean/, "TaskRow declara la propiedad closable");
  assert.match(taskRows, /onCloseRow\?:\s*\(key:\s*string\)\s*=>\s*void/, "TaskRows expone callback de cierre");
  assert.match(taskRows, /startHoldClose\(row\.key\)/, "cierre por presión sostenida solo para filas closable");
  assert.match(taskRows, /Mantén presionado para cerrar la sesión/, "el title anuncia el cierre por presión sostenida");
});
