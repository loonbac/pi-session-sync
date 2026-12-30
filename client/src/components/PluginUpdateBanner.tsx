"use client";

/* ─────────────────────────────────────────────────────────
 * PLUGIN UPDATE BANNER — aviso compacto en el rail cuando hay
 * actualizaciones de plugins de Pi pendientes o en curso.
 * ───────────────────────────────────────────────────────── */

export interface PluginUpdateItem {
  name: string;
  kind: "npm" | "git" | "pi";
  currentVersion: string;
  latestVersion: string;
}

export type PluginUpdatePhase = "stopping_sessions" | "installing" | "reopening_sessions";

export type PluginUpdateState =
  | { kind: "idle"; lastCheckedAt: number | null; lastUpdatedAt: number | null }
  | { kind: "checking"; lastCheckedAt: number | null; lastUpdatedAt: number | null }
  | {
      kind: "available";
      checkedAt: number;
      lastUpdatedAt: number | null;
      updates: PluginUpdateItem[];
    }
  | {
      kind: "updating";
      startedAt: number;
      updates: PluginUpdateItem[];
      phase: PluginUpdatePhase;
      sessionCount: number;
    }
  | {
      kind: "error";
      attemptedAt: number;
      lastCheckedAt: number | null;
      lastUpdatedAt: number | null;
      error: string;
      updates: PluginUpdateItem[];
    };

export interface PluginUpdateBannerProps {
  state: PluginUpdateState;
  onUpdate: () => void;
}

function isNullableTimestamp(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function readPluginUpdateItem(raw: unknown): PluginUpdateItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as {
    name?: unknown;
    kind?: unknown;
    currentVersion?: unknown;
    latestVersion?: unknown;
  };
  if (
    typeof item.name !== "string" ||
    item.name.trim() === "" ||
    (item.kind !== "npm" && item.kind !== "git" && item.kind !== "pi") ||
    typeof item.currentVersion !== "string" ||
    typeof item.latestVersion !== "string"
  ) {
    return null;
  }
  return {
    name: item.name,
    kind: item.kind,
    currentVersion: item.currentVersion,
    latestVersion: item.latestVersion
  };
}

function readPluginUpdateItems(raw: unknown): PluginUpdateItem[] | null {
  if (!Array.isArray(raw)) return null;
  const result: PluginUpdateItem[] = [];
  for (const entry of raw) {
    const item = readPluginUpdateItem(entry);
    if (!item) return null;
    result.push(item);
  }
  return result;
}

function isPluginUpdatePhase(value: unknown): value is PluginUpdatePhase {
  return (
    value === "stopping_sessions" || value === "installing" || value === "reopening_sessions"
  );
}

/** Valida en tiempo de ejecución el estado recibido por SSE o `./plugins/status`. */
export function readPluginUpdateState(raw: unknown): PluginUpdateState | null {
  if (!raw || typeof raw !== "object") return null;
  const state = raw as {
    kind?: unknown;
    lastCheckedAt?: unknown;
    lastUpdatedAt?: unknown;
    checkedAt?: unknown;
    updates?: unknown;
    startedAt?: unknown;
    phase?: unknown;
    sessionCount?: unknown;
    attemptedAt?: unknown;
    error?: unknown;
  };
  switch (state.kind) {
    case "idle":
      if (!isNullableTimestamp(state.lastCheckedAt) || !isNullableTimestamp(state.lastUpdatedAt)) {
        return null;
      }
      return {
        kind: "idle",
        lastCheckedAt: state.lastCheckedAt,
        lastUpdatedAt: state.lastUpdatedAt
      };
    case "checking":
      if (!isNullableTimestamp(state.lastCheckedAt) || !isNullableTimestamp(state.lastUpdatedAt)) {
        return null;
      }
      return {
        kind: "checking",
        lastCheckedAt: state.lastCheckedAt,
        lastUpdatedAt: state.lastUpdatedAt
      };
    case "available": {
      const updates = readPluginUpdateItems(state.updates);
      if (!isTimestamp(state.checkedAt) || !isNullableTimestamp(state.lastUpdatedAt) || !updates) {
        return null;
      }
      return {
        kind: "available",
        checkedAt: state.checkedAt,
        lastUpdatedAt: state.lastUpdatedAt,
        updates
      };
    }
    case "updating": {
      const updates = readPluginUpdateItems(state.updates);
      if (
        !isTimestamp(state.startedAt) ||
        !updates ||
        !isPluginUpdatePhase(state.phase) ||
        !isTimestamp(state.sessionCount)
      ) {
        return null;
      }
      return {
        kind: "updating",
        startedAt: state.startedAt,
        updates,
        phase: state.phase,
        sessionCount: state.sessionCount
      };
    }
    case "error": {
      const updates = readPluginUpdateItems(state.updates);
      if (
        !isTimestamp(state.attemptedAt) ||
        !isNullableTimestamp(state.lastCheckedAt) ||
        !isNullableTimestamp(state.lastUpdatedAt) ||
        typeof state.error !== "string" ||
        !updates
      ) {
        return null;
      }
      return {
        kind: "error",
        attemptedAt: state.attemptedAt,
        lastCheckedAt: state.lastCheckedAt,
        lastUpdatedAt: state.lastUpdatedAt,
        error: state.error,
        updates
      };
    }
  }
  return null;
}

/** Texto corto en español para la fase visible de una actualización en curso. */
export function describePluginUpdatePhase(phase: PluginUpdatePhase): string {
  switch (phase) {
    case "stopping_sessions":
      return "Cerrando sesiones…";
    case "installing":
      return "Instalando actualizaciones…";
    case "reopening_sessions":
      return "Reabriendo sesiones…";
  }
}

function updateKey(item: PluginUpdateItem, index: number): string {
  return `${item.name}:${item.kind}:${item.currentVersion}:${item.latestVersion}:${index}`;
}

export default function PluginUpdateBanner({ state, onUpdate }: PluginUpdateBannerProps) {
  switch (state.kind) {
    case "idle":
    case "checking":
      return null;
    case "available":
      return (
        <div className="anim-panel-enter roam-plugin-banner mx-2.5 mb-1.5 rounded-[10px] border border-line bg-surface p-2.5">
          <p className="roam-plugin-banner-title text-[13px] font-medium text-ink">
            {state.updates.length === 1
              ? "1 actualización pendiente"
              : `${state.updates.length} actualizaciones pendientes`}
          </p>
          <ul className="roam-plugin-banner-list mt-1.5 flex flex-col gap-1">
            {state.updates.map((item, index) => (
              <li
                key={updateKey(item, index)}
                className="flex min-w-0 items-baseline gap-1.5 text-[12px] leading-[1.4] text-ink-2"
              >
                <span className="truncate font-medium text-ink">{item.name}</span>
                <span className="shrink-0 text-ink-3">
                  {item.currentVersion} → {item.latestVersion}
                </span>
              </li>
            ))}
          </ul>
          <p className="roam-plugin-banner-note mt-1.5 text-[12px] leading-[1.4] text-ink-3">
            Las sesiones abiertas se cerrarán y se reabrirán tal como están.
          </p>
          <button
            type="button"
            onClick={onUpdate}
            className="btn-spring mt-2 inline-flex min-h-11 sm:min-h-9 w-full items-center justify-center rounded-control bg-accent px-3 text-[13px] font-medium text-white hover:brightness-105 active:brightness-95"
          >
            Actualizar
          </button>
        </div>
      );
    case "updating":
      return (
        <div
          role="status"
          aria-live="polite"
          className="anim-panel-enter roam-plugin-banner mx-2.5 mb-1.5 rounded-[10px] border border-line bg-surface p-2.5"
        >
          <p className="text-[13px] font-medium text-ink">Actualizando plugins</p>
          <p className="mt-1 text-[12px] leading-[1.4] text-ink-2">
            {describePluginUpdatePhase(state.phase)}
          </p>
        </div>
      );
    case "error":
      return (
        <div
          role="alert"
          className="anim-panel-enter roam-plugin-banner mx-2.5 mb-1.5 rounded-[10px] border border-[color-mix(in_srgb,var(--red)_42%,transparent)] bg-[color-mix(in_srgb,var(--red)_10%,var(--surface))] p-2.5"
        >
          <div className="flex items-center gap-1.5 text-red">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
              <circle cx="12" cy="12" r="9.5" />
              <path d="M12 8v4.5M12 16h.01" />
            </svg>
            <p className="text-[13px] font-medium">No se pudieron actualizar los plugins</p>
          </div>
          <p className="mt-1 text-[12px] leading-[1.4] text-ink-2" title={state.error}>
            {state.error}
          </p>
          <button
            type="button"
            onClick={onUpdate}
            className="btn-spring mt-2 inline-flex min-h-11 sm:min-h-9 w-full items-center justify-center rounded-control border border-[color-mix(in_srgb,var(--red)_35%,transparent)] px-3 text-[13px] font-medium text-red hover:bg-red-tint"
          >
            Reintentar
          </button>
        </div>
      );
  }
}
