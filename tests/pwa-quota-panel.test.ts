import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatQuotaPercent,
  formatRelativeAge,
  formatResetCountdown,
  quotaTone
} from "../client/src/components/QuotaPanel.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => readFileSync(join(here, "..", rel), "utf8");

test("formatResetCountdown devuelve null si falta o no se puede parsear", () => {
  assert.equal(formatResetCountdown(undefined, 1_700_000_000_000), null);
  assert.equal(formatResetCountdown("", 1_700_000_000_000), null);
  assert.equal(formatResetCountdown("no-es-fecha", 1_700_000_000_000), null);
});

test("formatResetCountdown marca ahora cuando ya venció o es exacto", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatResetCountdown(new Date(now - 60_000).toISOString(), now), "ahora");
  assert.equal(formatResetCountdown(new Date(now).toISOString(), now), "ahora");
});

test("formatResetCountdown formatea minutos, horas y días compactos", () => {
  const now = 1_700_000_000_000;
  const at = (ms: number) => new Date(now + ms).toISOString();

  assert.equal(formatResetCountdown(at(30_000), now), "1m", "segundos positivos mínimos son 1m");
  assert.equal(formatResetCountdown(at(59 * 60_000), now), "59m");
  assert.equal(formatResetCountdown(at(2 * 3_600_000 + 28 * 60_000), now), "2h 28m");
  assert.equal(formatResetCountdown(at(23 * 3_600_000 + 59 * 60_000), now), "23h 59m");
  assert.equal(formatResetCountdown(at(24 * 3_600_000), now), "1d 0h");
  assert.equal(formatResetCountdown(at(28 * 3_600_000 + 10 * 60_000), now), "1d 4h");
});

test("formatRelativeAge distingue ahora, minutos, horas y días", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRelativeAge(now - 10_000, now), "ahora");
  assert.equal(formatRelativeAge(now - 44_999, now), "ahora");
  assert.equal(formatRelativeAge(now - 45_000, now), "hace 1m");
  assert.equal(formatRelativeAge(now - 5 * 60_000, now), "hace 5m");
  assert.equal(formatRelativeAge(now - 59 * 60_000, now), "hace 59m");
  assert.equal(formatRelativeAge(now - 3 * 3_600_000, now), "hace 3h");
  assert.equal(formatRelativeAge(now - 23 * 3_600_000, now), "hace 23h");
  assert.equal(formatRelativeAge(now - 24 * 3_600_000, now), "hace 1d");
  assert.equal(formatRelativeAge(now - 3 * 86_400_000, now), "hace 3d");
});

test("quotaTone aplica umbrales de 10% y 25%", () => {
  assert.equal(quotaTone(0), "critical");
  assert.equal(quotaTone(0.099), "critical");
  assert.equal(quotaTone(0.1), "warn");
  assert.equal(quotaTone(0.249), "warn");
  assert.equal(quotaTone(0.25), "ok");
  assert.equal(quotaTone(0.49), "ok");
  assert.equal(quotaTone(1), "ok");
});

test("formatQuotaPercent redondea y recorta a [0, 1]", () => {
  assert.equal(formatQuotaPercent(0), "0%");
  assert.equal(formatQuotaPercent(0.4866), "49%");
  assert.equal(formatQuotaPercent(1), "100%");
  assert.equal(formatQuotaPercent(-0.4), "0%");
  assert.equal(formatQuotaPercent(1.8), "100%");
});

test("QuotaPanel cubre los cuatro estados explícitos y sin default", () => {
  const panel = source("client/src/components/QuotaPanel.tsx");
  assert.match(panel, /switch\s*\(state\.kind\)/, "decide la vista por el discriminante explícito");
  assert.match(panel, /case "idle":/, "estado idle");
  assert.match(panel, /case "error":/, "estado error");
  assert.match(panel, /case "ok":/, "estado ok");
  assert.match(panel, /case "stale":/, "estado stale");
  assert.doesNotMatch(panel, /\bdefault\s*:/, "sin rama default: el switch es exhaustivo");

  assert.match(panel, /Antigravity/, "muestra el proveedor Antigravity");
  assert.match(panel, /\{logo\}\s*<span className="roam-quota-title">\{title\}<\/span>/, "muestra el logo SVG a la izquierda del título");
  assert.match(panel, /title="Antigravity"\s+logo=\{<AntigravityLogo \/>\}/, "pasa el logo SVG de Antigravity a la sección");
  assert.match(panel, /viewBox="0 0 16 15"/, "usa el SVG oficial de Antigravity");
  assert.match(panel, /Consultando cuota…/, "texto de espera para idle");
  assert.match(panel, /No disponible/, "texto de error para error");
  assert.match(panel, /title=\{state\.error\}/, "el error queda como tooltip");
  assert.match(panel, /Desactualizado: \$\{state\.error\}/, "la marca stale conserva el motivo");
  assert.match(panel, /Claude \/ GPT/, "etiqueta legible para el pool Claude / GPT");
  assert.match(panel, /"Gemini"/, "etiqueta legible para el pool Gemini");
  assert.match(panel, /OpenCode Go/, "muestra el proveedor OpenCode Go");
  assert.match(panel, /<OpenCodeLogo \/>/, "muestra el logo SVG de OpenCode Go");
  assert.match(panel, /viewBox="0 0 512 512"/, "usa el SVG oficial de OpenCode");
  assert.match(panel, /WorkBuddy/, "muestra el proveedor WorkBuddy");
  assert.match(panel, /<WorkbuddyLogo \/>/, "muestra el logo SVG de WorkBuddy");
  assert.match(panel, /Créditos/, "etiqueta para packs de créditos de WorkBuddy");
  assert.match(panel, /Mensual/, "ventana mensual primaria para OpenCode Go");
  assert.match(panel, /Semanal/, "ventana semanal");
  assert.match(panel, /"5h"/, "ventana de 5 horas secundaria");
  assert.match(panel, /formatResetCountdown\(bucket\.resetTime, nowMs\)/, "el conteo se calcula localmente desde resetTime");
  assert.match(panel, /setInterval\(/, "actualiza el reloj local con un interval");
  assert.match(panel, /60_000/, "el tick local corre cada 60s sin pedir al servidor");
  assert.match(panel, /tabular-nums/, "números tabulares para evitar saltos");
  assert.match(panel, /role="progressbar"/, "las barras se anuncian como progressbar");
  assert.match(panel, /aria-valuenow=/, "con valor actual accesible");
  assert.match(panel, /aria-valuemin=\{0\}/, "mínimo 0");
  assert.match(panel, /aria-valuemax=\{100\}/, "máximo 100");
  assert.match(panel, /aria-label="Actualizar cuota"/, "el botón de refresco tiene nombre accesible");
  assert.match(panel, /quota-fill-\$\{tone\}/, "el color de la barra depende del tono");
  assert.match(panel, /animation: "spin /, "el icono gira mientras refresca");
  assert.match(panel, /roam-quota-refresh/, "el botón de refresco tiene clase propia");
});

test("QuotaPanel abre un globo flotante sin porcentaje único ambiguo", () => {
  const panel = source("client/src/components/QuotaPanel.tsx");
  assert.match(panel, /btn-row-spring[\s\S]*?rounded-control[\s\S]*?hover:bg-hover/, "botón Uso con el lenguaje spring del rail");
  assert.match(panel, /aria-expanded=\{open\}/, "el botón anuncia el estado abierto del globo");
  assert.match(panel, /aria-controls=\{popoverId\}/, "el botón apunta al globo flotante");
  assert.match(panel, /role="dialog"/, "el globo flotante se anuncia como diálogo");
  assert.match(panel, /fixed z-\[100\]/, "el globo flota por encima del rail");
  assert.match(panel, /Escape/, "cierra el globo al pulsar Escape");
  assert.match(panel, /pointerdown/, "cierra el globo al hacer clic fuera");
  assert.match(panel, />Uso<\/span>/, "el botón se titula Uso");
  assert.doesNotMatch(panel, /lowestRemainingPercent|lowestPercent/, "no resume varios proveedores en un único porcentaje ambiguo");
});

test("main.tsx escucha SSE de quota, refresca por POST y monta QuotaPanel junto a ThemeToggle en la misma barra", () => {
  const main = source("client/src/main.tsx");
  assert.match(main, /from "\.\/components\/QuotaPanel"/, "importa el componente de cuota");
  assert.match(main, /eventName === "quota"/, "distingue el evento SSE quota");
  assert.match(main, /readQuotaSnapshot/, "valida la instantánea antes de aplicarla");
  assert.match(main, /value === "idle" \|\| value === "ok"/, "acepta solo los cuatro estados explícitos");
  assert.match(main, /fetch\("\.\/quota\/refresh",\s*\{[\s\S]*?method: "POST"/, "el refresco manual va por POST ./quota/refresh");
  assert.match(main, /authHeaders\(token\)/, "las llamadas de cuota usan la autenticación existente");
  assert.match(main, /<QuotaPanel/, "renderiza QuotaPanel en el rail");
  assert.match(main, /antigravity=\{quota\.providers\.antigravity\}/, "pasa el estado del proveedor Antigravity");
  assert.match(main, /opencode=\{quota\.providers\.opencode\}/, "pasa el estado del proveedor OpenCode Go");
  assert.match(main, /workbuddy=\{quota\.providers\.workbuddy\}/, "pasa el estado del proveedor WorkBuddy");
  assert.match(main, /onRefresh=\{handleRefreshQuota\}/, "conecta el botón al refresco manual");
  assert.match(main, /roam-rail-scroll min-h-0 flex-1 overflow-y-auto/, "la lista de sesiones conserva su scroll interno");
  assert.match(main, /applySessions\(payload as Aggregate\)/, "los eventos SSE de sesiones siguen igual");
  const footer = main.slice(main.indexOf('<footer className="roam-foot">'), main.indexOf("</footer>"));
  assert.match(footer, /<QuotaPanel/, "QuotaPanel vive dentro de la misma barra roam-foot");
  assert.match(footer, /<ThemeToggle/, "ThemeToggle vive dentro de la misma barra roam-foot");
  assert.doesNotMatch(main, /roam-quota-footer/, "sin segunda barra apilada para cuota");
});
