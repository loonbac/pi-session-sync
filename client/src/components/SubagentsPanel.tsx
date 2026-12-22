"use client";

import { useEffect, useState } from "react";

/* ─────────────────────────────────────────────────────────
 * SUBAGENTS PANEL — read-only card with tabs and activity
 * rows (label, agent, duration, summary). No prompt bar.
 * ───────────────────────────────────────────────────────── */

export type SubagentStatus =
  | "starting"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "unknown";

export interface SubagentSummary {
  id: string;
  agent: string;
  label: string;
  status: SubagentStatus;
  parentSessionId?: string;
  model?: string;
  startedAt?: number;
  endedAt?: number;
  lastActivityAt?: number;
  turns?: number;
  toolCalls?: number;
  summary?: string;
}

type Tab = "active" | "recent";

const LIVE_STATUSES: ReadonlySet<SubagentStatus> = new Set(["starting", "queued", "running"]);

function isLiveStatus(status: SubagentStatus): boolean {
  return LIVE_STATUSES.has(status);
}

function statusLabel(status: SubagentStatus): string {
  switch (status) {
    case "starting":
      return "Arrancando";
    case "queued":
      return "En cola";
    case "running":
      return "En curso";
    case "completed":
      return "Listo";
    case "failed":
      return "Falló";
    case "timed_out":
      return "Tiempo agotado";
    case "cancelled":
      return "Cancelado";
    case "unknown":
      return "Estado desconocido";
  }
}

function formatDuration(item: SubagentSummary, nowMs: number): string {
  const start = item.startedAt;
  const end = isLiveStatus(item.status) ? nowMs : (item.endedAt ?? item.lastActivityAt);
  if (start === undefined || end === undefined || end < start) return "";
  const totalSeconds = Math.floor((end - start) / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function dotClass(status: SubagentStatus): string {
  switch (status) {
    case "starting":
    case "queued":
    case "running":
      return "bg-accent";
    case "completed":
      return "bg-green";
    case "failed":
    case "timed_out":
      return "bg-red";
    case "cancelled":
    case "unknown":
      return "bg-ink-3";
  }
}

function SubagentRow({ item, nowMs }: { item: SubagentSummary; nowMs: number }) {
  const live = isLiveStatus(item.status);
  const duration = formatDuration(item, nowMs);
  const metaParts: string[] = [];
  if (typeof item.turns === "number") metaParts.push(`${item.turns} ${item.turns === 1 ? "turno" : "turnos"}`);
  if (typeof item.toolCalls === "number") metaParts.push(`${item.toolCalls} ${item.toolCalls === 1 ? "herramienta" : "herramientas"}`);

  return (
    <div
      className="flex w-full flex-col gap-1 border-b border-line-soft pb-2.5 last:border-b-0 last:pb-0 transition-[opacity,filter,transform] duration-400"
      style={{
        opacity: live ? 0.92 : 1,
        transformOrigin: "top left",
        transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
        animation: "fade-up 400ms cubic-bezier(0.23,1,0.32,1) both",
      }}
    >
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] leading-[1.3]">
        <span
          className={`size-1.5 shrink-0 rounded-full ${dotClass(item.status)}`}
          style={live ? { animation: "pulse-dot 1.6s ease-in-out infinite" } : undefined}
          title={statusLabel(item.status)}
          aria-hidden="true"
        />
        <span className="font-medium text-ink">{item.label}</span>
        <span className="text-ink-2">{item.agent}</span>
        {duration !== "" && <span className="tabular-nums text-ink-3">{duration}</span>}
        <span className="sr-only">{statusLabel(item.status)}</span>
      </div>
      {item.summary ? (
        <p className="text-[13px] leading-normal text-ink break-words [overflow-wrap:anywhere]">
          {item.summary}
        </p>
      ) : (
        <p className="text-[12.5px] leading-normal text-ink-3">
          {statusLabel(item.status)}
        </p>
      )}
      {metaParts.length > 0 && (
        <span className="text-[11.5px] tabular-nums text-ink-3">{metaParts.join(" · ")}</span>
      )}
    </div>
  );
}

export default function SubagentsPanel({
  subagents,
  loading = false,
  error = "",
  onRefresh,
  onClose,
  className = "",
}: {
  subagents: SubagentSummary[];
  loading?: boolean;
  error?: string;
  onRefresh?: () => void;
  onClose?: () => void;
  className?: string;
}) {
  const active = subagents.filter((item) => isLiveStatus(item.status));
  const [tab, setTab] = useState<Tab>(() => (active.length > 0 ? "active" : "recent"));
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasLive = active.length > 0;
  useEffect(() => {
    if (!hasLive) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasLive]);

  const visible = tab === "active" ? active : subagents;

  return (
    <section
      aria-label="Subagentes"
      className={`flex max-h-[min(60vh,420px)] w-full flex-col overflow-hidden rounded-[14px] bg-surface shadow-card ${className}`}
    >
      {/* header — tabs + actions */}
      <div className="flex shrink-0 items-center justify-between border-b border-line p-1.5">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-pressed={tab === "active"}
            onClick={() => setTab("active")}
            className={`rounded-[6px] px-2 py-[3px] text-[13px] text-ink transition-[background-color,opacity] duration-100 ${
              tab === "active" ? "bg-field" : "opacity-50 hover:opacity-75"
            }`}
          >
            Activos{active.length > 0 ? ` (${active.length})` : ""}
          </button>
          <button
            type="button"
            aria-pressed={tab === "recent"}
            onClick={() => setTab("recent")}
            className={`rounded-[6px] px-2 py-[3px] text-[13px] text-ink transition-[background-color,opacity] duration-100 ${
              tab === "recent" ? "bg-field" : "opacity-50 hover:opacity-75"
            }`}
          >
            Recientes
          </button>
        </div>
        <div className="flex items-center gap-1">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              aria-label="Actualizar subagentes"
              disabled={loading}
              className="flex size-6 items-center justify-center rounded-[6px] text-ink-3 transition-colors duration-100 hover:bg-hover hover:text-ink-2 disabled:opacity-40"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={loading ? { animation: "spin 1s linear infinite" } : undefined}
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
              </svg>
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar subagentes"
              className="flex size-6 items-center justify-center rounded-[6px] text-ink-3 transition-colors duration-100 hover:bg-hover hover:text-ink-2"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* scrollable list — no mini prompt bar */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5">
        {error !== "" && (
          <p role="status" className="text-[12.5px] text-red">
            {error}
          </p>
        )}
        {visible.length === 0 ? (
          <p className="py-4 text-center text-[13px] text-ink-3">
            {loading
              ? "Cargando subagentes…"
              : tab === "active"
              ? "Sin subagentes en curso."
              : "Sin subagentes recientes."}
          </p>
        ) : (
          visible.map((item) => <SubagentRow key={item.id} item={item} nowMs={nowMs} />)
        )}
      </div>
    </section>
  );
}
