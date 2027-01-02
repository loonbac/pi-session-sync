import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Agregado diario de tokens de asistente desde los transcripts JSONL
 * visibles para este daemon (`<sessionsDir>/<proyecto>/*.jsonl` más el
 * layout plano de `gentle-agents/sessions`, el mismo que recorre
 * `findTranscript` en `src/shared/thread.ts`).
 *
 * Cada línea `message` con rol `assistant` y `message.usage` aporta sus
 * tokens al día UTC de su `timestamp`. Los archivos se cachean por
 * identidad (`mtimeMs` + `size`): un transcript es append-only, así que
 * solo se re-parsea el archivo que cambió desde la última lectura. La
 * primera pasada sobre un directorio grande es la única lenta; las
 * siguientes reutilizan el caché por archivo.
 */

export interface TokenUsageDay {
  /** Día UTC `YYYY-MM-DD`. */
  date: string;
  tokens: number;
}

export interface TokenUsageReport {
  /** Días con consumo > 0, ordenados por fecha. */
  days: TokenUsageDay[];
  /** Tokens del día UTC de `generatedAt`. */
  today: number;
  /** Tokens del mes UTC de `generatedAt`. */
  thisMonth: number;
  /** Tokens de todos los días registrados. */
  allTime: number;
  /** ISO del momento en que se cerró el agregado. */
  generatedAt: string;
}

export interface TokenUsageAggregator {
  report(): Promise<TokenUsageReport>;
}

interface FileCacheEntry {
  mtimeMs: number;
  size: number;
  /** Tokens por día UTC aportados por este archivo. */
  byDay: Map<string, number>;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Tokens de un turno asistente: `totalTokens` si viene, o la suma de partes. */
function turnTokens(usage: unknown): number {
  if (!isRecord(usage)) return 0;
  const num = (key: string): number => {
    const value = usage[key];
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  };
  const total = num("totalTokens");
  if (total > 0) return total;
  return num("input") + num("output") + num("cacheRead") + num("cacheWrite");
}

/** Suma los tokens por día de un transcript completo, línea a línea. */
export function tokenDaysFromTranscript(raw: string): Map<string, number> {
  const byDay = new Map<string, number>();
  for (const line of raw.split("\n")) {
    // La mayoría de las líneas no lleva usage: el filtro por texto evita
    // parsear JSON en cada renglón de transcripts de cientos de MB.
    if (!line.includes('"usage"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) continue;
    if (entry.message.role !== "assistant") continue;
    const tokens = turnTokens(entry.message.usage);
    if (tokens <= 0) continue;
    const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
    const date = timestamp.slice(0, 10);
    if (!DAY_PATTERN.test(date)) continue;
    byDay.set(date, (byDay.get(date) ?? 0) + tokens);
  }
  return byDay;
}

async function listTranscriptFiles(sessionsDir: string): Promise<string[]> {
  const bases = [sessionsDir, join(dirname(sessionsDir), "gentle-agents", "sessions")];
  const files: string[] = [];
  for (const base of bases) {
    let projects: string[];
    try {
      projects = await readdir(base);
    } catch {
      continue;
    }
    for (const project of projects) {
      const dir = join(base, project);
      let entries;
      try {
        const info = await stat(dir);
        if (info.isFile() && project.endsWith(".jsonl")) {
          files.push(dir);
          continue;
        }
        if (!info.isDirectory()) continue;
        entries = await readdir(dir);
      } catch {
        continue;
      }
      for (const file of entries) {
        if (file.endsWith(".jsonl")) files.push(join(dir, file));
      }
    }
  }
  return files;
}

export interface TokenUsageAggregatorOptions {
  sessionsDir: string;
  /** Reloj inyectable para pruebas; por defecto la fecha real. */
  now?: () => Date;
}

export function createTokenUsageAggregator(options: TokenUsageAggregatorOptions): TokenUsageAggregator {
  const cache = new Map<string, FileCacheEntry>();
  let inflight: Promise<TokenUsageReport> | null = null;

  async function buildReport(at: Date): Promise<TokenUsageReport> {
    const files = await listTranscriptFiles(options.sessionsDir);
    const seen = new Set<string>();
    const totals = new Map<string, number>();
    for (const file of files) {
      seen.add(file);
      let mtimeMs = 0;
      let size = 0;
      try {
        const info = await stat(file);
        mtimeMs = info.mtimeMs;
        size = info.size;
      } catch {
        continue;
      }
      let entry = cache.get(file);
      if (!entry || entry.mtimeMs !== mtimeMs || entry.size !== size) {
        let byDay: Map<string, number>;
        try {
          byDay = tokenDaysFromTranscript(await readFile(file, "utf8"));
        } catch {
          continue;
        }
        entry = { mtimeMs, size, byDay };
        cache.set(file, entry);
      }
      for (const [date, tokens] of entry.byDay) {
        totals.set(date, (totals.get(date) ?? 0) + tokens);
      }
    }
    // Archivos borrados desde la última pasada salen del caché.
    for (const cached of cache.keys()) {
      if (!seen.has(cached)) cache.delete(cached);
    }
    const days: TokenUsageDay[] = [...totals.entries()]
      .filter(([, tokens]) => tokens > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([date, tokens]) => ({ date, tokens }));
    const generatedAt = at.toISOString();
    const todayKey = generatedAt.slice(0, 10);
    const monthKey = todayKey.slice(0, 7);
    let today = 0;
    let thisMonth = 0;
    let allTime = 0;
    for (const day of days) {
      allTime += day.tokens;
      if (day.date === todayKey) today = day.tokens;
      if (day.date.startsWith(monthKey)) thisMonth += day.tokens;
    }
    return { days, today, thisMonth, allTime, generatedAt };
  }

  return {
    report(): Promise<TokenUsageReport> {
      // Pasadas concurrentes comparten la misma lectura del directorio.
      inflight ??= buildReport(options.now?.() ?? new Date()).finally(() => {
        inflight = null;
      });
      return inflight;
    }
  };
}
