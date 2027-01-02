/**
 * Helpers puros del panel "Uso de tokens": formato compacto de conteos,
 * niveles del heatmap y construcción de las rejillas semana × día
 * (semana empezando en lunes, fechas UTC como vienen del agregado).
 */

export interface TokenUsageDay {
  date: string;
  tokens: number;
}

export interface TokenUsageReport {
  days: TokenUsageDay[];
  today: number;
  thisMonth: number;
  allTime: number;
  generatedAt: string;
}

/** `950`, `12.4k`, `473k`, `1.5b` — el formato corto de la imagen de referencia. */
export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  const scaled = (amount: number, suffix: string): string => {
    const text = amount >= 100 ? String(Math.round(amount)) : amount.toFixed(1).replace(/\.0$/, "");
    return `${text}${suffix}`;
  };
  if (value >= 1_000_000_000) return scaled(value / 1_000_000_000, "b");
  if (value >= 1_000_000) return scaled(value / 1_000_000, "M");
  if (value >= 1_000) return scaled(value / 1_000, "k");
  return String(Math.round(value));
}

/** Nivel 0 (sin uso) a 4 (máximo del periodo), por cuartiles del máximo. */
export function tokenUsageLevel(tokens: number, maxTokens: number): number {
  if (tokens <= 0 || maxTokens <= 0) return 0;
  if (maxTokens <= 4) return Math.min(4, Math.ceil(tokens));
  const level = Math.ceil((tokens / maxTokens) * 4);
  return Math.max(1, Math.min(4, level));
}

export interface TokenUsageCell {
  /** Día UTC `YYYY-MM-DD`. */
  date: string;
  tokens: number;
  level: number;
  inPeriod: boolean;
}

function utcDate(year: number, monthIndex: number, day: number): Date {
  return new Date(Date.UTC(year, monthIndex, day));
}

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Lunes de la semana que contiene a `date` (UTC). */
function mondayOfWeek(date: Date): Date {
  const day = date.getUTCDay();
  const offset = (day + 6) % 7;
  return utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - offset);
}

/**
 * Rejilla de un año: columnas = semanas (desde el lunes que contiene el
 * 1 de enero), filas = lunes..domingo. Celdas fuera del año quedan en
 * `inPeriod: false` para pintarlas vacías.
 */
export function buildYearGrid(days: TokenUsageDay[], year: number): TokenUsageCell[][] {
  const byDate = new Map(days.map((day) => [day.date, day.tokens]));
  const max = days.reduce((peak, day) => {
    const inYear = Number(day.date.slice(0, 4)) === year;
    return inYear ? Math.max(peak, day.tokens) : peak;
  }, 0);
  const start = mondayOfWeek(utcDate(year, 0, 1));
  const end = mondayOfWeek(utcDate(year, 11, 31));
  const weeks: TokenUsageCell[][] = [];
  for (let cursor = new Date(start); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 7)) {
    const week: TokenUsageCell[] = [];
    for (let row = 0; row < 7; row += 1) {
      const date = utcDate(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + row);
      const key = dateKey(date);
      const tokens = byDate.get(key) ?? 0;
      week.push({
        date: key,
        tokens,
        level: tokenUsageLevel(tokens, max),
        inPeriod: date.getUTCFullYear() === year
      });
    }
    weeks.push(week);
  }
  return weeks;
}

/** Rejilla de un mes: columnas = semanas del mes, filas = lunes..domingo. */
export function buildMonthGrid(days: TokenUsageDay[], year: number, monthIndex: number): TokenUsageCell[][] {
  const byDate = new Map(days.map((day) => [day.date, day.tokens]));
  const monthPrefix = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
  const max = days.reduce((peak, day) => (day.date.startsWith(monthPrefix) ? Math.max(peak, day.tokens) : peak), 0);
  const start = mondayOfWeek(utcDate(year, monthIndex, 1));
  const lastDay = utcDate(year, monthIndex + 1, 0);
  const end = mondayOfWeek(lastDay);
  const weeks: TokenUsageCell[][] = [];
  for (let cursor = new Date(start); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 7)) {
    const week: TokenUsageCell[] = [];
    for (let row = 0; row < 7; row += 1) {
      const date = utcDate(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + row);
      const key = dateKey(date);
      const tokens = byDate.get(key) ?? 0;
      week.push({
        date: key,
        tokens,
        level: tokenUsageLevel(tokens, max),
        inPeriod: date.getUTCFullYear() === year && date.getUTCMonth() === monthIndex
      });
    }
    weeks.push(week);
  }
  return weeks;
}

const MONTH_LABELS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

/**
 * Etiqueta de mes por columna para la vista anual: la columna que contiene
 * el día 1 lleva el nombre del mes; el resto, cadena vacía.
 */
export function yearMonthLabels(weeks: TokenUsageCell[][]): string[] {
  return weeks.map((week) => {
    if (!week[0]) return "";
    const firstOfMonth = week.find((cell) => cell.date.endsWith("-01") && cell.inPeriod);
    return firstOfMonth ? (MONTH_LABELS[Number(firstOfMonth.date.slice(5, 7)) - 1] ?? "") : "";
  });
}

/**
 * Valida el sobre mínimo del reporte recibido de `./token-usage`.
 * Devuelve null ante cualquier forma inesperada (el panel muestra error).
 */
export function readTokenUsageReport(raw: unknown): TokenUsageReport | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.days)) return null;
  const days: TokenUsageDay[] = [];
  for (const entry of record.days) {
    if (typeof entry !== "object" || entry === null) return null;
    const day = entry as Record<string, unknown>;
    if (typeof day.date !== "string" || typeof day.tokens !== "number" || !Number.isFinite(day.tokens)) return null;
    days.push({ date: day.date, tokens: day.tokens });
  }
  const num = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  return {
    days,
    today: num(record.today),
    thisMonth: num(record.thisMonth),
    allTime: num(record.allTime),
    generatedAt: typeof record.generatedAt === "string" ? record.generatedAt : ""
  };
}
