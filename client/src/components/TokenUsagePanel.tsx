import { useCallback, useEffect, useMemo, useState } from "react";
import { authHeaders } from "../lib/auth-headers";
import {
  buildMonthGrid,
  buildYearGrid,
  formatTokenCount,
  readTokenUsageReport,
  yearMonthLabels,
  type TokenUsageReport
} from "../lib/token-usage";

/**
 * Panel "Uso de tokens" del Inicio: heatmap diario estilo GitHub con los
 * totales del día, el mes y todo el histórico, alimentado por
 * `GET ./token-usage` (agregado real de los transcripts del daemon).
 * Vista anual por defecto (columnas = semanas); la vista mensual acota a
 * un mes. Vive bajo el hero: no desplaza las conversaciones ni las
 * notificaciones, solo suma una sección desplazable más.
 */

const MONTH_NAMES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"
];

const WEEKDAY_LABELS = ["Lun", "", "Mié", "", "Vie", "", ""];

const LEVEL_FILL = [
  "var(--inset)",
  "color-mix(in srgb, var(--accent) 30%, var(--inset))",
  "color-mix(in srgb, var(--accent) 55%, var(--inset))",
  "color-mix(in srgb, var(--accent) 78%, var(--inset))",
  "var(--accent)"
];

type UsageView = "year" | "month";

const CLIENT_CACHE_KEY = "pi-sync:token-usage:v1";
const CLIENT_CACHE_TTL_MS = 60_000;

interface CachedTokenUsage {
  report: TokenUsageReport;
  fetchedAt: number;
}

let memoryCache: CachedTokenUsage | null = null;

function readCachedTokenUsage(): CachedTokenUsage | null {
  if (memoryCache) return memoryCache;
  try {
    const raw = window.localStorage.getItem(CLIENT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { report?: unknown; fetchedAt?: unknown };
    const report = readTokenUsageReport(parsed.report);
    if (!report || typeof parsed.fetchedAt !== "number" || !Number.isFinite(parsed.fetchedAt)) {
      return null;
    }
    memoryCache = { report, fetchedAt: parsed.fetchedAt };
    return memoryCache;
  } catch {
    return null;
  }
}

function writeCachedTokenUsage(report: TokenUsageReport): void {
  const entry: CachedTokenUsage = { report, fetchedAt: Date.now() };
  memoryCache = entry;
  try {
    window.localStorage.setItem(CLIENT_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // Ignorar cuotas o modo privado sin almacenamiento.
  }
}

export default function TokenUsagePanel({
  token,
  startCollapsed = false
}: {
  token: string;
  /** Con notificaciones pendientes el panel arranca colapsado para no empujar el Inicio fuera de pantalla. */
  startCollapsed?: boolean;
}) {
  const initialCache = useMemo(() => readCachedTokenUsage(), []);
  const [report, setReport] = useState<TokenUsageReport | null>(() => initialCache?.report ?? null);
  const [loading, setLoading] = useState(() => !initialCache);
  const [failed, setFailed] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [view, setView] = useState<UsageView>("year");
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? !startCollapsed;

  const generated = useMemo(() => {
    const parsed = report?.generatedAt ? new Date(report.generatedAt) : new Date();
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }, [report]);
  const [year, setYear] = useState<number>(() => new Date().getUTCFullYear());
  const [monthIndex, setMonthIndex] = useState<number>(() => new Date().getUTCMonth());
  const [yearSeeded, setYearSeeded] = useState(false);

  // La primera respuesta fija el periodo inicial a su fecha de generación.
  useEffect(() => {
    if (report && !yearSeeded) {
      setYear(generated.getUTCFullYear());
      setMonthIndex(generated.getUTCMonth());
      setYearSeeded(true);
    }
  }, [report, generated, yearSeeded]);

  const load = useCallback(
    async (force: boolean) => {
      if (!force) {
        const cached = readCachedTokenUsage();
        if (cached && Date.now() - cached.fetchedAt < CLIENT_CACHE_TTL_MS) {
          setReport(cached.report);
          setLoading(false);
          return;
        }
      }
      setLoading(true);
      setFailed(false);
      try {
        const response = await fetch("./token-usage", {
          headers: force
            ? { ...authHeaders(token), "x-token-usage-refresh": "1" }
            : authHeaders(token),
          cache: "no-store"
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const parsed = readTokenUsageReport(await response.json());
        if (!parsed) throw new Error("forma inesperada");
        writeCachedTokenUsage(parsed);
        setReport(parsed);
      } catch {
        setFailed(true);
      } finally {
        setLoading(false);
      }
    },
    [token]
  );

  useEffect(() => {
    void load(refreshTick > 0);
  }, [load, refreshTick]);

  const weeks = useMemo(() => {
    if (!report) return [];
    return view === "year" ? buildYearGrid(report.days, year) : buildMonthGrid(report.days, year, monthIndex);
  }, [report, view, year, monthIndex]);
  const monthLabels = useMemo(() => (view === "year" ? yearMonthLabels(weeks) : []), [weeks, view]);

  const shiftPeriod = (direction: 1 | -1): void => {
    if (view === "year") {
      setYear((current) => current + direction);
      return;
    }
    setMonthIndex((current) => {
      const next = current + direction;
      if (next > 11) {
        setYear((currentYear) => currentYear + 1);
        return 0;
      }
      if (next < 0) {
        setYear((currentYear) => currentYear - 1);
        return 11;
      }
      return next;
    });
  };

  const periodLabel =
    view === "year" ? String(year) : `${MONTH_NAMES[monthIndex]} ${year}`;

  return (
    <section
      aria-label="Uso de tokens"
      className="mt-3 w-full overflow-x-clip rounded-[12px] border border-line bg-surface p-4 shadow-card"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-[14px] font-semibold text-ink">Uso de tokens</h2>
        {report && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] tabular-nums text-ink-3">
            <span>
              Hoy <strong className="font-semibold text-ink">{formatTokenCount(report.today)}</strong>
            </span>
            <span>
              Este mes <strong className="font-semibold text-ink">{formatTokenCount(report.thisMonth)}</strong>
            </span>
            <span>
              Total <strong className="font-semibold text-ink">{formatTokenCount(report.allTime)}</strong>
            </span>
          </p>
        )}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label={view === "year" ? "Año anterior" : "Mes anterior"}
            onClick={() => shiftPeriod(-1)}
            className="btn-spring flex size-8 items-center justify-center rounded-full text-ink-3 hover:bg-hover hover:text-ink"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <span className="min-w-[4.25rem] text-center text-[12.5px] font-medium tabular-nums text-ink capitalize" aria-live="polite">
            {periodLabel}
          </span>
          <button
            type="button"
            aria-label={view === "year" ? "Año siguiente" : "Mes siguiente"}
            onClick={() => shiftPeriod(1)}
            className="btn-spring flex size-8 items-center justify-center rounded-full text-ink-3 hover:bg-hover hover:text-ink"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
          </button>
          <div role="group" aria-label="Periodo del heatmap" className="ml-1 flex rounded-full border border-line p-0.5">
            {(["year", "month"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => setView(option)}
                className={`btn-spring rounded-full px-2.5 py-1 text-[12px] font-medium [@media(pointer:coarse)]:min-h-9 ${
                  view === option ? "bg-inset text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {option === "year" ? "Año" : "Mes"}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? "Colapsar panel de uso de tokens" : "Expandir panel de uso de tokens"}
            onClick={() => setUserOpen(!open)}
            className="btn-spring flex size-8 items-center justify-center rounded-full text-ink-3 hover:bg-hover hover:text-ink"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={open ? "rotate-180 transition-transform" : "transition-transform"}><path d="M5 9l7 7 7-7" /></svg>
          </button>
          <button
            type="button"
            onClick={() => setRefreshTick((tick) => tick + 1)}
            disabled={loading}
            className="btn-spring ml-1 rounded-full px-2.5 py-1.5 text-[12.5px] font-medium text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-60 [@media(pointer:coarse)]:min-h-11"
          >
            {loading ? "Calculando…" : "Actualizar"}
          </button>
        </div>
      </div>

      {failed && !report ? (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--red)_24%,transparent)] bg-red-tint px-3 py-2 text-[13px] text-red">
          <span>No se pudo leer el uso de tokens de este servidor.</span>
          <button
            type="button"
            onClick={() => setRefreshTick((tick) => tick + 1)}
            className="btn-spring rounded-full border border-current px-3 py-1.5 font-medium [@media(pointer:coarse)]:min-h-11"
          >
            Reintentar
          </button>
        </div>
      ) : loading && !report ? (
        <p aria-busy="true" className="mt-4 text-[13px] text-ink-3">
          Calculando el uso desde los transcripts…
        </p>
      ) : (
        open && (
        <div className="mt-3.5">
          <div
            style={{
              maxWidth:
                view === "month"
                  ? `calc(2rem + ${weeks.length * 18 + Math.max(0, weeks.length - 1) * 3}px)`
                  : undefined
            }}
          >
            {view === "month" && (
              <div
                className="mb-1 grid text-[10px] capitalize text-ink-3"
                style={{
                  gridTemplateColumns: `2rem repeat(${weeks.length}, minmax(0, 1fr))`,
                  gap: "0 3px",
                  marginLeft: 0
                }}
                aria-hidden="true"
              >
                <span />
                {weeks.map((week, index) => (
                  <span key={index}>{week.some((cell) => cell.date.endsWith("-01")) ? MONTH_NAMES[monthIndex].slice(0, 3) : ""}</span>
                ))}
              </div>
            )}
            <div className="flex gap-[6px]">
              <div
                className="grid w-7 shrink-0 text-[10px] leading-none text-ink-3"
                style={{ gridTemplateRows: "repeat(7, minmax(0, 1fr))", gap: view === "month" ? "3px" : "2px" }}
                aria-hidden="true"
              >
                {WEEKDAY_LABELS.map((label, index) => (
                  <span key={index} className="flex items-center">{label}</span>
                ))}
              </div>
              <div className="min-w-0 flex-1">
                {view === "year" && (
                  <div
                    className="mb-1 grid text-[10px] capitalize text-ink-3"
                    style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))`, gap: "0 2px" }}
                    aria-hidden="true"
                  >
                    {monthLabels.map((label, index) => (
                      <span key={index} className="overflow-visible whitespace-nowrap">{label}</span>
                    ))}
                  </div>
                )}
                <div
                  className="grid"
                  role="img"
                  aria-label={`Mapa de calor de tokens de ${periodLabel}`}
                  style={{
                    gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))`,
                    gridTemplateRows: "repeat(7, auto)",
                    gridAutoFlow: "column",
                    gap: view === "month" ? "3px" : "2px"
                  }}
                >
                  {weeks.flatMap((week, weekIndex) =>
                    week.map((cell) => (
                      <div
                        key={`${weekIndex}-${cell.date}`}
                        title={`${cell.date} — ${cell.tokens.toLocaleString("es")} tokens`}
                        className="aspect-square w-full rounded-[2px]"
                        style={{
                          backgroundColor: cell.inPeriod ? LEVEL_FILL[cell.level] : "transparent",
                          opacity: cell.inPeriod ? 1 : 0
                        }}
                      />
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
          <div className="mt-2 flex items-center justify-end gap-1.5 text-[11px] text-ink-3">
            <span>Menos</span>
            {LEVEL_FILL.map((fill, index) => (
              <span key={index} className="size-[9px] rounded-[2px]" style={{ backgroundColor: fill }} aria-hidden="true" />
            ))}
            <span>Más</span>
          </div>
        </div>
        )
      )}
    </section>
  );
}
