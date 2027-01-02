import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("HomeView: agente libre + notificaciones, arranca con POST ./home-agent/start autenticado", () => {
  const src = source("components/HomeView.tsx");
  assert.match(src, /Agente libre/, "tarjeta del agente sin workspace");
  assert.match(src, /Notificaciones/, "sección de notificaciones");
  assert.match(src, /¿Por dónde empezamos\?/, "saludo hero centrado");
  assert.match(src, /Preguntarle al agente/, "composer píldora central");
  assert.doesNotMatch(src, /Continuar conversación/, "sin chip redundante: Conversaciones anteriores ya cubre continuar");
  assert.match(src, /Conversaciones anteriores/, "lista de conversaciones título-fecha bajo el composer");
  assert.match(src, /Intl\.DateTimeFormat\("es"/, "fechas estilo 23 dic");
  assert.match(src, /fetch\(\s*["']\.\/home-agent\/start["']/, "arranca la sesión del agente");
  assert.match(src, /fresh: true/, "el hero crea una conversación nueva por envío");
  assert.match(src, /fetch\(\s*["']\.\/send["']/, "envía el primer mensaje al agente");
  assert.match(src, /authHeaders\(token\)/, "usa el token del dispositivo");
  assert.match(src, /onOpenSession/, "abre la sesión devuelta");
});

test("main.tsx: Inicio es la vista vacía, con botón en el rail y HomeView montado", () => {
  const src = source("main.tsx");
  assert.match(src, /import\s+HomeView[^\n]*from\s+["']\.\/components\/HomeView["']/);
  assert.match(src, /case "empty":[\s\S]{0,300}<HomeView/, "la vista empty renderiza HomeView");
  assert.match(src, />\s*Inicio\s*<\/span>/, "botón Inicio en el rail");
  assert.match(src, /setMainView\(\{ kind: "empty" \}\)/, "el botón vuelve a Inicio");
});

test("main.tsx: el agente de Inicio no aparece en el panel lateral", () => {
  const src = source("main.tsx");
  assert.match(
    src,
    /groupByProject\(unmatchedSessions\.filter\(\(session\) => !isHomeAgentSession\(session\)\)\)/,
    "visibleGroups excluye a TODAS las sesiones del agente de Inicio, no solo la última"
  );
  assert.match(
    src,
    /allSessions\.some\(\(session\) => !isHomeAgentSession\(session\)\)/,
    "hasAnySessions tampoco cuenta a las sesiones del agente de Inicio"
  );
  assert.match(src, /session\.homeAgent === true/, "la marca viene del daemon en cada snapshot");
});

test("main.tsx: Conversaciones anteriores solo incluye ids persistidos del agente de Inicio", () => {
  const src = source("main.tsx");
  assert.match(src, /isHomeAgentSession[\s\S]{0,300}session\.homeAgent === true/, "la marca del daemon manda");
  assert.match(src, /homeConversationIds\.has\(session\.sessionId\)/, "respaldo por ids persistidos");
  assert.doesNotMatch(
    src,
    /homeConversations[\s\S]{0,300}workspaces\.some/,
    "sin filtro por cwd: las sesiones del PC sin workspace ya no se cuelan"
  );
  assert.match(src, /conversations=\{homeConversations\}/, "la lista llega a HomeView");
});

test("HomeView: cola de aprobación respondible en Inicio y swipe para descartar avisos", () => {
  const src = source("components/HomeView.tsx");
  assert.match(src, /fetch\(\s*["']\.\/answer["']/, "responde desde la propia notificación");
  assert.match(src, /en espera/, "contador de la cola");
  assert.match(src, /onPointerDown/, "swipe horizontal para descartar");
  assert.equal((src.match(/variant="inline"/g) ?? []).length, 2, "tarjeta y permiso inline sin chrome de modal");
  assert.match(src, /notification\.kind !== "done"/, "avisos de turno terminado fuera del feed de Inicio");
  assert.match(src, /dismissNotification/, "descartar quita el aviso y avanza la cola");
  assert.match(src, /min-h-full/, "centrado vertical sin recorte del contenido alto");
  assert.match(src, /notification\.kind !== "approval"/, "los avisos de aprobación viven en la cola, no duplicados en el feed");
  const main = source("main.tsx");
  assert.match(main, /pendingApprovals=\{homePendingApprovals\}/, "main pasa la cola a HomeView");
  assert.match(main, /event\.kind !== "done"/, "los eventos done no alimentan el feed de Inicio");
});

test("el rail ya no tiene buscador: se eliminó con su estado y su filtro", () => {
  const main = source("main.tsx");
  assert.doesNotMatch(main, /placeholder="Buscar"/, "sin input de búsqueda en el rail");
  assert.doesNotMatch(main, /matchesSessionQuery/, "sin filtro de búsqueda residual");
});

test("main.tsx: estado del agente vía GET ./home-agent y feed de notificaciones derivado", () => {
  const src = source("main.tsx");
  assert.match(src, /fetch\("\.\/home-agent"/, "main lee el estado del agente");
  assert.match(src, /setHomeNotifications/, "feed de notificaciones en el cliente");
  assert.match(
    src,
    /diffSessionNotifications[\s\S]{0,1200}setHomeNotifications/,
    "los eventos de sesión alimentan el feed de Inicio"
  );
});
