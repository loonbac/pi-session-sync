"use client";

import { useEffect, useState } from "react";

/* ─────────────────────────────────────────────────────────
 * QUOTA PANEL — panel compacto de cuota de Antigravity en el
 * pie del rail izquierdo (ventanas semanal y 5h por pool).
 * ───────────────────────────────────────────────────────── */

export type QuotaWindow = "weekly" | "5h";

export interface QuotaBucket {
  id: string;
  name: string;
  window: QuotaWindow;
  remainingFraction: number;
  resetTime?: string;
}

export interface QuotaGroup {
  id: string;
  label: string;
  buckets: QuotaBucket[];
}

export type ProviderQuotaState =
  | { kind: "idle" }
  | { kind: "ok"; fetchedAt: number; groups: QuotaGroup[] }
  | { kind: "stale"; fetchedAt: number; groups: QuotaGroup[]; error: string }
  | { kind: "error"; error: string; attemptedAt: number };

export interface QuotaSnapshot {
  updatedAt: number;
  providers: { antigravity: ProviderQuotaState };
}

export type QuotaTone = "ok" | "warn" | "critical";

export interface QuotaPanelProps {
  state: ProviderQuotaState;
  refreshing: boolean;
  onRefresh: () => void;
}

const MINUTE_MS = 60_000;

/** Devuelve la fracción restante (0..1) saneada para calcular tono y barra. */
function clampQuotaFraction(remainingFraction: number): number {
  if (!Number.isFinite(remainingFraction)) return 0;
  if (remainingFraction <= 0) return 0;
  if (remainingFraction >= 1) return 1;
  return remainingFraction;
}

/** Conteo compacto hasta `resetTime` (ISO de fecha o parseable por Date).
 * Devuelve `null` si falta o no se puede parsear; `"ahora"` si ya venció.
 */
export function formatResetCountdown(resetTime: string | undefined, nowMs: number): string | null {
  if (!resetTime) return null;
  const targetMs = Date.parse(resetTime);
  if (!Number.isFinite(targetMs)) return null;
  const deltaMs = targetMs - nowMs;
  if (deltaMs <= 0) return "ahora";
  const totalMinutes = Math.floor(deltaMs / MINUTE_MS);
  if (totalMinutes >= 60) {
    const totalHours = Math.floor(totalMinutes / 60);
    if (totalHours >= 24) {
      const days = Math.floor(totalHours / 24);
      const hours = totalHours % 24;
      return `${days}d ${hours}h`;
    }
    const minutes = totalMinutes % 60;
    return `${totalHours}h ${minutes}m`;
  }
  return `${Math.max(1, totalMinutes)}m`;
}

/** Antigüedad relativa breve de la última lectura confirmada. */
export function formatRelativeAge(fetchedAt: number, nowMs: number): string {
  const deltaMs = Math.max(0, nowMs - fetchedAt);
  if (deltaMs < 45_000) return "ahora";
  const totalMinutes = Math.floor(deltaMs / MINUTE_MS);
  if (totalMinutes < 60) return `hace ${Math.max(1, totalMinutes)}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) return `hace ${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  return `hace ${days}d`;
}

/** Tono semáforo para el remanente: crítico <10%, aviso <25%, resto ok. */
export function quotaTone(remainingFraction: number): QuotaTone {
  const clamped = clampQuotaFraction(remainingFraction);
  if (clamped < 0.1) return "critical";
  if (clamped < 0.25) return "warn";
  return "ok";
}

/** Porcentaje entero redondeado con clamp [0, 1]. */
export function formatQuotaPercent(remainingFraction: number): string {
  const clamped = clampQuotaFraction(remainingFraction);
  return `${Math.round(clamped * 100)}%`;
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={spinning ? { animation: "spin 1s linear infinite" } : undefined}
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
    </svg>
  );
}

function RefreshButton({
  refreshing,
  onRefresh
}: {
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onRefresh}
      aria-label="Actualizar cuota"
      disabled={refreshing}
      className="roam-quota-refresh"
    >
      <RefreshIcon spinning={refreshing} />
    </button>
  );
}

function bucketForWindow(buckets: QuotaBucket[], target: QuotaWindow): QuotaBucket | undefined {
  return buckets.find((bucket) => bucket.window === target);
}

function QuotaBarRow({
  label,
  bucket,
  variant,
  nowMs
}: {
  label: string;
  bucket: QuotaBucket;
  variant: "primary" | "secondary";
  nowMs: number;
}) {
  const fraction = clampQuotaFraction(bucket.remainingFraction);
  const percent = formatQuotaPercent(fraction);
  const tone = quotaTone(fraction);
  const countdown = formatResetCountdown(bucket.resetTime, nowMs);
  const ariaLabel = `${label}: ${percent} restante${countdown ? `, reinicia ${countdown}` : ""}`;

  return (
    <div className={`roam-quota-row roam-quota-row-${variant} tabular-nums`}>
      <span className="roam-quota-window">{label}</span>
      <div
        className={`roam-quota-track roam-quota-track-${variant}`}
        role="progressbar"
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={ariaLabel}
      >
        <span
          className={`roam-quota-fill roam-quota-fill-${tone}`}
          style={{ width: `${Math.round(fraction * 100)}%` }}
        />
      </div>
      <span className="roam-quota-value">
        <span>{percent}</span>
        {countdown && (
          <>
            <span className="roam-quota-sep" aria-hidden="true">
              ·
            </span>
            <span className="roam-quota-countdown">{countdown}</span>
          </>
        )}
      </span>
    </div>
  );
}

function groupDisplayLabel(group: QuotaGroup): string {
  if (group.id === "gemini") return "Gemini";
  if (group.id === "claude") return "Claude / GPT";
  return group.label;
}

function QuotaGroupRow({ group, nowMs }: { group: QuotaGroup; nowMs: number }) {
  const primary = bucketForWindow(group.buckets, "weekly");
  const secondary = bucketForWindow(group.buckets, "5h");
  if (!primary && !secondary) return null;

  return (
    <div className="roam-quota-group min-w-0">
      <h3 className="roam-quota-group-title">{groupDisplayLabel(group)}</h3>
      {primary && (
        <QuotaBarRow label="Semanal" bucket={primary} variant="primary" nowMs={nowMs} />
      )}
      {secondary && (
        <QuotaBarRow label="5h" bucket={secondary} variant="secondary" nowMs={nowMs} />
      )}
    </div>
  );
}

function QuotaHeader({
  meta,
  staleTitle,
  showStaleDot,
  refreshing,
  onRefresh
}: {
  meta?: string;
  staleTitle?: string;
  showStaleDot?: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="roam-quota-head min-w-0">
      <span className="roam-quota-title">Antigravity</span>
      {showStaleDot && (
        <span
          className="roam-quota-stale-dot"
          title={staleTitle}
          aria-label={staleTitle}
          role="img"
        />
      )}
      {meta && <span className="roam-quota-age min-w-0 tabular-nums">{meta}</span>}
      <span className="roam-quota-refresh-wrap">
        <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
      </span>
    </div>
  );
}

export default function QuotaPanel({ state, refreshing, onRefresh }: QuotaPanelProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const live = state.kind === "ok" || state.kind === "stale";

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNowMs(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, [live]);

  switch (state.kind) {
    case "idle":
      return (
        <section className="roam-quota" aria-label="Cuota de Antigravity">
          <QuotaHeader refreshing={refreshing} onRefresh={onRefresh} />
          <p className="roam-quota-note">Consultando cuota…</p>
        </section>
      );
    case "error":
      return (
        <section className="roam-quota" aria-label="Cuota de Antigravity">
          <QuotaHeader refreshing={refreshing} onRefresh={onRefresh} />
          <p className="roam-quota-note roam-quota-note-error" title={state.error}>
            No disponible
          </p>
        </section>
      );
    case "ok":
    case "stale": {
      const isStale = state.kind === "stale";
      const age = formatRelativeAge(state.fetchedAt, nowMs);
      return (
        <section className="roam-quota" aria-label="Cuota de Antigravity">
          <QuotaHeader
            meta={age}
            showStaleDot={isStale}
            staleTitle={state.kind === "stale" ? `Desactualizado: ${state.error}` : undefined}
            refreshing={refreshing}
            onRefresh={onRefresh}
          />
          {state.groups.length > 0 ? (
            <div className="roam-quota-groups min-w-0">
              {state.groups.map((group) => (
                <QuotaGroupRow key={group.id} group={group} nowMs={nowMs} />
              ))}
            </div>
          ) : (
            <p className="roam-quota-note">Sin cuota reportada</p>
          )}
        </section>
      );
    }
  }
}
