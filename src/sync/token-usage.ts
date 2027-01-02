import { mkdir, open, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Agregado diario de tokens de asistente desde los transcripts JSONL
 * visibles para este daemon (`<sessionsDir>/<proyecto>/*.jsonl` más el
 * layout plano de `gentle-agents/sessions`, el mismo que recorre
 * `findTranscript` en `src/shared/thread.ts`).
 *
 * Optimizado para directorios de varios GB:
 * - Lee cada transcript de forma incremental desde el último byte completo
 *   consumido (`offset`) cuando `ino` coincide y el archivo creció, en chunks
 *   de 1 MiB para evitar picos de memoria.
 * - Persiste un índice compacto en disco (`cachePath`) de forma atómica para
 *   que los reinicios del daemon no re-escaneen todo el histórico.
 * - Soporta `ttlMs` con `stale-while-revalidate` y `force: true` para que
 *   `GET /token-usage` responda en milisegundos sin bloquear al cliente.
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

export interface TokenUsageReportOptions {
  /** Ignora el TTL en memoria y fuerza una pasada incremental síncrona. */
  force?: boolean;
}

export interface TokenUsageAggregator {
  report(options?: TokenUsageReportOptions): Promise<TokenUsageReport>;
}

interface TrailingTokenContribution {
  date: string;
  tokens: number;
}

interface FileCacheEntry {
  ino: number;
  mtimeMs: number;
  size: number;
  /** Bytes consumidos hasta el último `\n` (inclusive). */
  offset: number;
  /** Tokens por día UTC de las líneas terminadas en `\n` hasta `offset`. */
  byDay: Record<string, number>;
  /** Aporte de una posible última línea sin `\n` al final del archivo. */
  trailing: TrailingTokenContribution | null;
}

interface PersistedCacheFile {
  version: 1;
  files: Record<string, FileCacheEntry>;
}

const CACHE_VERSION = 1;
const READ_CHUNK_BYTES = 1024 * 1024;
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

function parseLineContribution(line: string): TrailingTokenContribution | null {
  // La mayoría de las líneas no lleva usage: el filtro por texto evita
  // parsear JSON en cada renglón de transcripts de cientos de MB.
  if (!line.includes('"usage"')) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) return null;
  if (entry.message.role !== "assistant") return null;
  const tokens = turnTokens(entry.message.usage);
  if (tokens <= 0) return null;
  const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
  const date = timestamp.slice(0, 10);
  if (!DAY_PATTERN.test(date)) return null;
  return { date, tokens };
}

/** Suma los tokens por día de un transcript completo, línea a línea. */
export function tokenDaysFromTranscript(raw: string): Map<string, number> {
  const byDay = new Map<string, number>();
  for (const line of raw.split("\n")) {
    const contribution = parseLineContribution(line);
    if (!contribution) continue;
    byDay.set(contribution.date, (byDay.get(contribution.date) ?? 0) + contribution.tokens);
  }
  return byDay;
}

async function scanTranscriptIncremental(
  filePath: string,
  startOffset: number,
  targetSize: number,
  byDay: Record<string, number>
): Promise<{ offset: number; trailing: TrailingTokenContribution | null }> {
  const handle = await open(filePath, "r");
  try {
    const chunkBuf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(1, targetSize - startOffset)));
    let position = startOffset;
    let lastCompleteOffset = startOffset;
    let carry = Buffer.alloc(0);

    while (position < targetSize) {
      const toRead = Math.min(chunkBuf.length, targetSize - position);
      const { bytesRead } = await handle.read(chunkBuf, 0, toRead, position);
      if (bytesRead <= 0) break;
      position += bytesRead;

      const slice = chunkBuf.subarray(0, bytesRead);
      const combined = carry.length > 0 ? Buffer.concat([carry, slice]) : slice;
      let lineStart = 0;
      let newlineAt = combined.indexOf(0x0a, lineStart);
      while (newlineAt !== -1) {
        const line = combined.subarray(lineStart, newlineAt).toString("utf8");
        const contribution = parseLineContribution(line);
        if (contribution) {
          byDay[contribution.date] = (byDay[contribution.date] ?? 0) + contribution.tokens;
        }
        lastCompleteOffset += newlineAt - lineStart + 1;
        lineStart = newlineAt + 1;
        newlineAt = combined.indexOf(0x0a, lineStart);
      }
      carry = lineStart < combined.length ? Buffer.from(combined.subarray(lineStart)) : Buffer.alloc(0);
    }

    const trailing = carry.length > 0 ? parseLineContribution(carry.toString("utf8")) : null;
    return { offset: lastCompleteOffset, trailing };
  } finally {
    await handle.close();
  }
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

function isValidCacheEntry(value: unknown): value is FileCacheEntry {
  if (!isRecord(value)) return false;
  if (
    typeof value.ino !== "number" ||
    typeof value.mtimeMs !== "number" ||
    typeof value.size !== "number" ||
    typeof value.offset !== "number" ||
    value.offset < 0 ||
    value.offset > value.size ||
    !isRecord(value.byDay)
  ) {
    return false;
  }
  for (const [key, tokens] of Object.entries(value.byDay)) {
    if (!DAY_PATTERN.test(key) || typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
      return false;
    }
  }
  if (value.trailing !== null) {
    if (
      !isRecord(value.trailing) ||
      typeof value.trailing.date !== "string" ||
      !DAY_PATTERN.test(value.trailing.date) ||
      typeof value.trailing.tokens !== "number" ||
      !Number.isFinite(value.trailing.tokens) ||
      value.trailing.tokens < 0
    ) {
      return false;
    }
  }
  return true;
}

async function loadPersistedCache(cachePath: string): Promise<Map<string, FileCacheEntry>> {
  const result = new Map<string, FileCacheEntry>();
  try {
    const raw = await readFile(cachePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== CACHE_VERSION || !isRecord(parsed.files)) {
      return result;
    }
    for (const [filePath, entry] of Object.entries(parsed.files)) {
      if (isValidCacheEntry(entry)) {
        result.set(filePath, entry);
      }
    }
  } catch {
    // Sin caché previo o corrupto: se reconstruye desde los transcripts.
  }
  return result;
}

async function savePersistedCache(cachePath: string, cache: Map<string, FileCacheEntry>): Promise<void> {
  try {
    await mkdir(dirname(cachePath), { recursive: true });
    const payload: PersistedCacheFile = {
      version: CACHE_VERSION,
      files: Object.fromEntries(cache.entries())
    };
    const tmpPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmpPath, JSON.stringify(payload), "utf8");
    await rename(tmpPath, cachePath);
  } catch {
    // Persistir el caché es best-effort; nunca debe romper el endpoint.
  }
}

export interface TokenUsageAggregatorOptions {
  sessionsDir: string;
  /** Reloj inyectable para pruebas; por defecto la fecha real. */
  now?: () => Date;
  /** Ruta opcional para persistir el índice incremental en disco. */
  cachePath?: string;
  /** Ventana (ms) en la que el último reporte en memoria se devuelve al instante. */
  ttlMs?: number;
}

export function createTokenUsageAggregator(options: TokenUsageAggregatorOptions): TokenUsageAggregator {
  const cache = new Map<string, FileCacheEntry>();
  const ttlMs = options.ttlMs ?? 0;
  let cacheLoaded = !options.cachePath;
  let inflight: Promise<TokenUsageReport> | null = null;
  let lastReport: TokenUsageReport | null = null;
  let lastBuiltAt = 0;

  async function ensureCacheLoaded(): Promise<void> {
    if (cacheLoaded) return;
    cacheLoaded = true;
    if (!options.cachePath) return;
    const loaded = await loadPersistedCache(options.cachePath);
    for (const [key, entry] of loaded) {
      cache.set(key, entry);
    }
  }

  async function buildReport(at: Date): Promise<TokenUsageReport> {
    await ensureCacheLoaded();
    const files = await listTranscriptFiles(options.sessionsDir);
    const seen = new Set<string>();
    const totals = new Map<string, number>();
    let dirty = false;

    for (const file of files) {
      seen.add(file);
      let ino = 0;
      let mtimeMs = 0;
      let size = 0;
      try {
        const info = await stat(file);
        ino = info.ino;
        mtimeMs = info.mtimeMs;
        size = info.size;
      } catch {
        continue;
      }
      let entry = cache.get(file);
      if (!entry || entry.ino !== ino || entry.mtimeMs !== mtimeMs || entry.size !== size) {
        const canAppend = Boolean(entry && entry.ino === ino && size >= entry.offset);
        const byDay: Record<string, number> = canAppend && entry ? { ...entry.byDay } : {};
        const startOffset = canAppend && entry ? entry.offset : 0;
        try {
          const scanned = await scanTranscriptIncremental(file, startOffset, size, byDay);
          entry = {
            ino,
            mtimeMs,
            size,
            offset: scanned.offset,
            byDay,
            trailing: scanned.trailing
          };
          cache.set(file, entry);
          dirty = true;
        } catch {
          continue;
        }
      }
      for (const [date, tokens] of Object.entries(entry.byDay)) {
        totals.set(date, (totals.get(date) ?? 0) + tokens);
      }
      if (entry.trailing) {
        totals.set(entry.trailing.date, (totals.get(entry.trailing.date) ?? 0) + entry.trailing.tokens);
      }
    }

    // Archivos borrados desde la última pasada salen del caché.
    for (const cached of cache.keys()) {
      if (!seen.has(cached)) {
        cache.delete(cached);
        dirty = true;
      }
    }

    if (dirty && options.cachePath) {
      await savePersistedCache(options.cachePath, cache);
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
    const report: TokenUsageReport = { days, today, thisMonth, allTime, generatedAt };
    lastReport = report;
    lastBuiltAt = at.getTime();
    return report;
  }

  function triggerBuild(at: Date): Promise<TokenUsageReport> {
    // Pasadas concurrentes comparten la misma lectura del directorio.
    inflight ??= buildReport(at).finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return {
    report(reportOptions: TokenUsageReportOptions = {}): Promise<TokenUsageReport> {
      const nowDate = options.now?.() ?? new Date();
      if (!reportOptions.force && ttlMs > 0 && lastReport) {
        const age = nowDate.getTime() - lastBuiltAt;
        if (age < ttlMs) {
          return Promise.resolve(lastReport);
        }
        // Stale-while-revalidate: devuelve el último snapshot al instante y refresca en segundo plano.
        void triggerBuild(nowDate).catch(() => undefined);
        return Promise.resolve(lastReport);
      }
      return triggerBuild(nowDate);
    }
  };
}
