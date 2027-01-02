import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildMonthGrid,
  buildYearGrid,
  formatTokenCount,
  readTokenUsageReport,
  tokenUsageLevel,
  yearMonthLabels
} from "../client/src/lib/token-usage.ts";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(rootDir, "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("formatTokenCount: formato corto de la referencia", () => {
  assert.equal(formatTokenCount(0), "0");
  assert.equal(formatTokenCount(950), "950");
  assert.equal(formatTokenCount(12_400), "12.4k");
  assert.equal(formatTokenCount(473_000_000), "473M");
  assert.equal(formatTokenCount(1_500_000_000), "1.5b");
});

test("tokenUsageLevel: 0 sin uso, cuartiles del máximo del periodo", () => {
  assert.equal(tokenUsageLevel(0, 100), 0);
  assert.equal(tokenUsageLevel(10, 100), 1);
  assert.equal(tokenUsageLevel(50, 100), 2);
  assert.equal(tokenUsageLevel(99, 100), 4);
  assert.equal(tokenUsageLevel(500, 0), 0);
});

test("buildYearGrid: semanas lunes-domingo del año, con celdas fuera del periodo marcadas", () => {
  const weeks = buildYearGrid(
    [
      { date: "2026-01-01", tokens: 100 },
      { date: "2026-12-31", tokens: 50 },
      { date: "2025-06-15", tokens: 999 }
    ],
    2026
  );
  const cells = weeks.flat();
  assert.ok(weeks.length >= 52 && weeks.length <= 54, "el año cubre 52-54 semanas");
  assert.ok(weeks.every((week) => week.length === 7), "cada semana tiene 7 filas");
  const jan1 = cells.find((cell) => cell.date === "2026-01-01");
  assert.equal(jan1?.tokens, 100);
  assert.equal(jan1?.level, 4, "100 es el máximo de 2026 (el dato de 2025 no cuenta para el año)");
  const dec31 = cells.find((cell) => cell.date === "2026-12-31");
  assert.equal(dec31?.tokens, 50);
  assert.ok(cells.some((cell) => !cell.inPeriod && cell.tokens === 0), "hay relleno fuera del año");
});

test("buildMonthGrid: solo el mes pedido está dentro del periodo", () => {
  const weeks = buildMonthGrid([{ date: "2026-11-20", tokens: 80 }], 2026, 10);
  const cells = weeks.flat();
  const day20 = cells.find((cell) => cell.date === "2026-11-20");
  assert.equal(day20?.inPeriod, true);
  assert.equal(day20?.tokens, 80);
  assert.ok(
    cells.some((cell) => !cell.inPeriod),
    "los días de meses vecinos quedan fuera"
  );
});

test("yearMonthLabels: una etiqueta de mes por columna que contiene el día 1", () => {
  const labels = yearMonthLabels(buildYearGrid([], 2026));
  const named = labels.filter((label) => label.length > 0);
  assert.deepEqual(named, ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"]);
});

test("readTokenUsageReport: valida el sobre y rechaza formas rotas", () => {
  const report = readTokenUsageReport({
    days: [{ date: "2026-11-20", tokens: 5 }],
    today: 5,
    thisMonth: 5,
    allTime: 5,
    generatedAt: "2026-11-20T12:00:00.000Z"
  });
  assert.equal(report?.allTime, 5);
  assert.equal(readTokenUsageReport(null), null);
  assert.equal(readTokenUsageReport({ days: "no" }), null);
  assert.equal(readTokenUsageReport({ days: [{ date: 1, tokens: 2 }] }), null);
});

test("TokenUsagePanel: consume ./token-usage autenticado y pinta el heatmap bajo el hero", () => {
  const panel = source("components/TokenUsagePanel.tsx");
  assert.match(panel, /fetch\(\s*["']\.\/token-usage["']/, "lee el agregado del daemon");
  assert.match(panel, /authHeaders\(token\)/, "usa el token del dispositivo");
  assert.match(panel, /Uso de tokens/, "título de la sección");
  assert.match(panel, /Hoy/, "total del día");
  assert.match(panel, /Este mes/, "total del mes");
  assert.match(panel, /Total/, "total histórico");
  assert.match(panel, /Menos/, "leyenda de la referencia");
  assert.match(panel, /Más/, "leyenda de la referencia");
  assert.match(panel, /aria-label=\{`Mapa de calor/, "el heatmap lleva nombre accesible");

  const home = source("components/HomeView.tsx");
  assert.match(home, /import TokenUsagePanel from ["']\.\/TokenUsagePanel["']/, "HomeView monta el panel");
  assert.match(home, /import HomeWallpaper from ["']\.\/HomeWallpaper["']/, "HomeView monta el wallpaper");
  assert.match(home, /<TokenUsagePanel token=\{token\} \/>|<TokenUsagePanel token=\{token\}/, "el panel recibe el token del dispositivo");
  const greetingAt = home.indexOf("¿Por dónde empezamos?");
  const panelAt = home.indexOf("<TokenUsagePanel");
  const conversationsAt = home.indexOf("Conversaciones anteriores");
  assert.ok(greetingAt > 0 && panelAt > greetingAt, "el panel va bajo el saludo del hero");
  assert.ok(conversationsAt > panelAt, "las conversaciones existentes quedan bajo el panel, sin moverse");
  assert.match(home, /¿Por dónde empezamos\?/, "el saludo existente se mantiene");
});

test("HomeWallpaper: fondo semitranslúcido detrás del contenido, sin interacción", () => {
  const wallpaper = source("components/HomeWallpaper.tsx");
  assert.match(wallpaper, /aria-hidden="true"/, "decorativo: fuera del árbol accesible");
  assert.match(wallpaper, /pointer-events-none/, "no intercepta toques ni clics");
  assert.match(wallpaper, /maskImage/, "se desvanece hacia el centro");
  assert.match(wallpaper, /var\(--accent\)/, "usa el acento del sistema de diseño");
});

test("server.ts: GET /token-usage sirve el agregado del daemon", () => {
  const server = readFileSync(join(rootDir, "src", "sync", "server.ts"), "utf8");
  assert.match(server, /path === ["']\/token-usage["']/, "ruta del agregado");
  assert.match(server, /createTokenUsageAggregator/, "agregador construido desde sessionsDir");
  assert.match(server, /path === "\/quota" \|\| path === "\/token-usage"/, "la ruta está en la allowlist isApiRoute y el handler autorizado la alcanza");
});
