"use client";

import { useEffect, useId, useState } from "react";

/* ─────────────────────────────────────────────────────────
 * QUOTA PANEL — panel compacto de cuota de Antigravity en el
 * pie del rail izquierdo (ventanas semanal y 5h por pool).
 * ───────────────────────────────────────────────────────── */

export type QuotaWindow = "monthly" | "weekly" | "5h" | "pack";

export interface QuotaBucket {
  id: string;
  name: string;
  window: QuotaWindow;
  remainingFraction: number;
  resetTime?: string;
  remaining?: number;
  limit?: number;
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
  providers: {
    antigravity: ProviderQuotaState;
    opencode: ProviderQuotaState;
    workbuddy: ProviderQuotaState;
  };
}

export type QuotaTone = "ok" | "warn" | "critical";

export interface QuotaPanelProps {
  antigravity: ProviderQuotaState;
  opencode: ProviderQuotaState;
  workbuddy: ProviderQuotaState;
  refreshing: boolean;
  onRefresh: () => void;
}

const MINUTE_MS = 60_000;
const QUOTA_COLLAPSED_KEY = "pi-sync-quota-collapsed";

function readQuotaCollapsedPreference(): boolean {
  try {
    return globalThis.localStorage?.getItem(QUOTA_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeQuotaCollapsedPreference(collapsed: boolean): void {
  try {
    globalThis.localStorage?.setItem(QUOTA_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Sin almacenamiento (modo privado): el panel simplemente no recuerda la elección.
  }
}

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

function AntigravityLogo() {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const maskId = `${uid}-m`;
  const f = (n: number) => `${uid}-f${n}`;

  return (
    <svg
      className="roam-quota-logo"
      width="15"
      height="14"
      viewBox="0 0 16 15"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <mask
        id={maskId}
        style={{ maskType: "alpha" }}
        maskUnits="userSpaceOnUse"
        x="0"
        y="0"
        width="16"
        height="15"
      >
        <path
          d="M14.0777 13.984C14.945 14.6345 16.2458 14.2008 15.0533 13.0084C11.476 9.53949 12.2349 0 7.79033 0C3.34579 0 4.10461 9.53949 0.527295 13.0084C-0.773543 14.3092 0.635692 14.6345 1.50293 13.984C4.86344 11.7076 4.64663 7.69664 7.79033 7.69664C10.934 7.69664 10.7172 11.7076 14.0777 13.984Z"
          fill="black"
        />
      </mask>
      <g mask={`url(#${maskId})`}>
        <g filter={`url(#${f(0)})`}>
          <path d="M-0.658907 -3.2306C-0.922679 -0.906781 1.07986 1.22861 3.81388 1.53894C6.54791 1.84927 8.97811 0.217009 9.24188 -2.10681C9.50565 -4.43063 7.50312 -6.56602 4.76909 -6.87635C2.03506 -7.18667 -0.395135 -5.55442 -0.658907 -3.2306Z" fill="#FFE432" />
        </g>
        <g filter={`url(#${f(1)})`}>
          <path d="M9.88233 4.36642C10.5673 7.31568 13.566 9.13902 16.5801 8.43896C19.5942 7.73891 21.4823 4.78056 20.7973 1.83131C20.1123 -1.11795 17.1136 -2.94128 14.0995 -2.24123C11.0854 -1.54118 9.19733 1.41717 9.88233 4.36642Z" fill="#FC413D" />
        </g>
        <g filter={`url(#${f(2)})`}>
          <path d="M-8.05291 6.34512C-7.18736 9.38883 -3.28925 10.9473 0.653774 9.82598C4.5968 8.7047 7.09158 5.32829 6.22603 2.28458C5.36048 -0.759142 1.46236 -2.31758 -2.48066 -1.19629C-6.42368 -0.0750048 -8.91846 3.3014 -8.05291 6.34512Z" fill="#00B95C" />
        </g>
        <g filter={`url(#${f(3)})`}>
          <path d="M-8.05291 6.34512C-7.18736 9.38883 -3.28925 10.9473 0.653774 9.82598C4.5968 8.7047 7.09158 5.32829 6.22603 2.28458C5.36048 -0.759142 1.46236 -2.31758 -2.48066 -1.19629C-6.42368 -0.0750048 -8.91846 3.3014 -8.05291 6.34512Z" fill="#00B95C" />
        </g>
        <g filter={`url(#${f(4)})`}>
          <path d="M-4.92402 8.86746C-2.75421 11.0837 0.982691 10.9438 3.42257 8.55507C5.86246 6.1663 6.08139 2.43321 3.91158 0.216963C1.74177 -1.99928 -1.99513 -1.85942 -4.43501 0.529349C-6.87489 2.91812 -7.09383 6.65122 -4.92402 8.86746Z" fill="#00B95C" />
        </g>
        <g filter={`url(#${f(5)})`}>
          <path d="M6.42819 17.2263C7.10197 20.1273 9.91278 21.953 12.7063 21.3042C15.4998 20.6553 17.2182 17.7777 16.5444 14.8767C15.8707 11.9757 13.0599 10.15 10.2663 10.7988C7.47281 11.4477 5.75441 14.3253 6.42819 17.2263Z" fill="#3186FF" />
        </g>
        <g filter={`url(#${f(6)})`}>
          <path d="M1.66508 -5.94539C0.254213 -2.80254 1.7978 0.951609 5.11277 2.43973C8.42774 3.92785 12.2588 2.58642 13.6696 -0.556431C15.0805 -3.69928 13.5369 -7.45343 10.222 -8.94155C6.90699 -10.4297 3.07594 -9.08824 1.66508 -5.94539Z" fill="#FBBC04" />
        </g>
        <g filter={`url(#${f(7)})`}>
          <path d="M-2.11428 24.3903C-5.52984 23.0496 0.307266 12.0177 1.75874 8.32038C3.21024 4.62304 7.15576 2.71272 10.5713 4.05357C13.9869 5.39442 18.0354 12.7796 16.5838 16.477C15.1323 20.1743 1.30129 25.7311 -2.11428 24.3903Z" fill="#3186FF" />
        </g>
        <g filter={`url(#${f(8)})`}>
          <path d="M18.5814 10.6598C17.6669 11.727 15.2806 11.1828 13.2514 9.44417C11.2222 7.70556 10.3185 5.43097 11.2329 4.3637C12.1473 3.29646 14.5336 3.84069 16.5628 5.57928C18.592 7.31789 19.4958 9.59249 18.5814 10.6598Z" fill="#749BFF" />
        </g>
        <g filter={`url(#${f(9)})`}>
          <path d="M11.7552 5.22715C15.5162 7.77124 19.8471 7.93838 21.4286 5.60045C23.0101 3.26253 21.2433 -0.695128 17.4823 -3.23922C13.7213 -5.78331 9.39044 -5.95044 7.80896 -3.61252C6.22747 -1.27459 7.99428 2.68306 11.7552 5.22715Z" fill="#FC413D" />
        </g>
        <g filter={`url(#${f(10)})`}>
          <path d="M-0.592149 1.08896C-1.5239 3.33663 -1.21959 5.59799 0.0875457 6.13985C1.39468 6.68171 3.20966 5.29888 4.14141 3.05121C5.07316 0.803541 4.76885 -1.45782 3.46171 -1.99968C2.15458 -2.54154 0.339602 -1.15871 -0.592149 1.08896Z" fill="#FFEE48" />
        </g>
      </g>
      <defs>
        <filter id={f(0)} x="-2.12817" y="-8.35998" width="12.8393" height="11.383" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="0.722959" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(1)} x="2.75168" y="-9.38089" width="25.1763" height="24.96" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="3.49513" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(2)} x="-14.1669" y="-7.50196" width="26.5068" height="23.6338" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.97119" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(3)} x="-14.1669" y="-7.50196" width="26.5068" height="23.6338" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.97119" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(4)} x="-12.3607" y="-7.29981" width="23.709" height="23.6846" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.97119" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(5)} x="0.634962" y="5.02095" width="21.7027" height="22.0616" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.82351" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(6)} x="-3.97547" y="-14.6666" width="23.2857" height="22.8313" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.5589" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(7)} x="-7.7407" y="-0.945408" width="29.1982" height="30.1105" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.2852" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(8)} x="6.78641" y="-0.27231" width="16.2415" height="15.5681" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.04485" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(9)} x="3.77526" y="-8.71693" width="21.687" height="19.4212" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="1.72712" result="effect1_foregroundBlur" />
        </filter>
        <filter id={f(10)} x="-5.40727" y="-6.39238" width="14.3639" height="16.9254" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="2.1376" result="effect1_foregroundBlur" />
        </filter>
      </defs>
    </svg>
  );
}

function OpenCodeLogo() {
  return (
    <svg
      className="roam-quota-logo"
      width="14"
      height="14"
      viewBox="0 0 512 512"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="512" height="512" rx="96" fill="var(--ink)" />
      <path d="M320 224V352H192V224H320Z" fill="var(--ink-3)" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z"
        fill="var(--canvas)"
      />
    </svg>
  );
}

function WorkbuddyLogo() {
  return (
    <svg
      className="roam-quota-logo"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="24" height="24" rx="5" fill="var(--ink)" />
      <path
        d="M5.5 7.5L8.2 16.5L12 9.5L15.8 16.5L18.5 7.5"
        stroke="var(--canvas)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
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
  const creditDetail =
    bucket.remaining !== undefined && bucket.limit !== undefined
      ? `${Math.round(bucket.remaining)}/${Math.round(bucket.limit)}`
      : null;
  const detail = creditDetail ?? formatResetCountdown(bucket.resetTime, nowMs);
  const ariaLabel = creditDetail
    ? `${label}: ${percent} restante (${creditDetail} créditos)`
    : `${label}: ${percent} restante${detail ? `, reinicia ${detail}` : ""}`;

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
        {detail && (
          <>
            <span className="roam-quota-sep" aria-hidden="true">
              ·
            </span>
            <span className="roam-quota-countdown">{detail}</span>
          </>
        )}
      </span>
    </div>
  );
}

function groupDisplayLabel(group: QuotaGroup): string {
  if (group.id === "gemini") return "Gemini";
  if (group.id === "claude") return "Claude / GPT";
  if (group.id === "opencode-go") return "OpenCode Go";
  if (group.id === "workbuddy") return "WorkBuddy";
  return group.label;
}

function QuotaGroupRow({
  group,
  nowMs,
  showTitle
}: {
  group: QuotaGroup;
  nowMs: number;
  showTitle: boolean;
}) {
  const monthly = bucketForWindow(group.buckets, "monthly");
  const weekly = bucketForWindow(group.buckets, "weekly");
  const fiveHour = bucketForWindow(group.buckets, "5h");
  const packs = group.buckets.filter((bucket) => bucket.window === "pack");
  if (!monthly && !weekly && !fiveHour && packs.length === 0) return null;

  return (
    <div className="roam-quota-group min-w-0">
      {showTitle && <h3 className="roam-quota-group-title">{groupDisplayLabel(group)}</h3>}
      {monthly && (
        <QuotaBarRow label="Mensual" bucket={monthly} variant="primary" nowMs={nowMs} />
      )}
      {weekly && (
        <QuotaBarRow
          label="Semanal"
          bucket={weekly}
          variant={monthly ? "secondary" : "primary"}
          nowMs={nowMs}
        />
      )}
      {fiveHour && (
        <QuotaBarRow label="5h" bucket={fiveHour} variant="secondary" nowMs={nowMs} />
      )}
      {packs.map((pack, idx) => (
        <QuotaBarRow
          key={pack.id}
          label={packs.length === 1 ? "Créditos" : pack.name}
          bucket={pack}
          variant={idx === 0 ? "primary" : "secondary"}
          nowMs={nowMs}
        />
      ))}
    </div>
  );
}

function QuotaHeader({
  title,
  logo,
  meta,
  staleTitle,
  showStaleDot,
  refreshing,
  onRefresh
}: {
  title: string;
  logo: React.ReactNode;
  meta?: string;
  staleTitle?: string;
  showStaleDot?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  return (
    <div className="roam-quota-head min-w-0">
      {logo}
      <span className="roam-quota-title">{title}</span>
      {showStaleDot && (
        <span
          className="roam-quota-stale-dot"
          title={staleTitle}
          aria-label={staleTitle}
          role="img"
        />
      )}
      {meta && <span className="roam-quota-age min-w-0 tabular-nums">{meta}</span>}
      {onRefresh && (
        <span className="roam-quota-refresh-wrap">
          <RefreshButton refreshing={Boolean(refreshing)} onRefresh={onRefresh} />
        </span>
      )}
    </div>
  );
}

function ProviderQuotaSection({
  title,
  logo,
  state,
  nowMs,
  showGroupTitles,
  refreshing,
  onRefresh
}: {
  title: string;
  logo: React.ReactNode;
  state: ProviderQuotaState;
  nowMs: number;
  showGroupTitles: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  switch (state.kind) {
    case "idle":
      return (
        <div className="roam-quota-provider min-w-0">
          <QuotaHeader title={title} logo={logo} refreshing={refreshing} onRefresh={onRefresh} />
          <p className="roam-quota-note">Consultando cuota…</p>
        </div>
      );
    case "error":
      return (
        <div className="roam-quota-provider min-w-0">
          <QuotaHeader title={title} logo={logo} refreshing={refreshing} onRefresh={onRefresh} />
          <p className="roam-quota-note roam-quota-note-error" title={state.error}>
            No disponible
          </p>
        </div>
      );
    case "ok":
    case "stale": {
      const isStale = state.kind === "stale";
      const age = formatRelativeAge(state.fetchedAt, nowMs);
      return (
        <div className="roam-quota-provider min-w-0">
          <QuotaHeader
            title={title}
            logo={logo}
            meta={age}
            showStaleDot={isStale}
            staleTitle={state.kind === "stale" ? `Desactualizado: ${state.error}` : undefined}
            refreshing={refreshing}
            onRefresh={onRefresh}
          />
          {state.groups.length > 0 ? (
            <div className="roam-quota-groups min-w-0">
              {state.groups.map((group) => (
                <QuotaGroupRow
                  key={group.id}
                  group={group}
                  nowMs={nowMs}
                  showTitle={showGroupTitles}
                />
              ))}
            </div>
          ) : (
            <p className="roam-quota-note">Sin cuota reportada</p>
          )}
        </div>
      );
    }
  }
}

function lowestRemainingPercent(states: ProviderQuotaState[]): number | null {
  let lowest: number | null = null;
  for (const state of states) {
    if (state.kind !== "ok" && state.kind !== "stale") continue;
    for (const group of state.groups) {
      for (const bucket of group.buckets) {
        const pct = Math.round(clampQuotaFraction(bucket.remainingFraction) * 100);
        if (lowest === null || pct < lowest) lowest = pct;
      }
    }
  }
  return lowest;
}

export default function QuotaPanel({
  antigravity,
  opencode,
  workbuddy,
  refreshing,
  onRefresh
}: QuotaPanelProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [collapsed, setCollapsed] = useState(readQuotaCollapsedPreference);
  const bodyId = useId();
  const toggleCollapsed = () => {
    setCollapsed((current) => {
      writeQuotaCollapsedPreference(!current);
      return !current;
    });
  };
  const live =
    antigravity.kind === "ok" ||
    antigravity.kind === "stale" ||
    opencode.kind === "ok" ||
    opencode.kind === "stale" ||
    workbuddy.kind === "ok" ||
    workbuddy.kind === "stale";

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNowMs(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, [live]);

  const lowestPercent = lowestRemainingPercent([antigravity, opencode, workbuddy]);

  return (
    <section className="roam-quota" aria-label="Cuota de proveedores">
      <button
        type="button"
        className="btn-row-spring -mx-1.5 flex w-full items-center gap-1.5 rounded-control px-1.5 py-1.5 text-left text-[13px] text-ink-2 hover:bg-hover"
        aria-expanded={!collapsed}
        aria-controls={bodyId}
        onClick={toggleCollapsed}
        title={collapsed ? "Mostrar uso" : "Ocultar uso"}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 transition-transform duration-200" style={{ transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)" }} aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span className="font-medium text-ink">Uso</span>
        {collapsed && lowestPercent !== null && (
          <span className="ml-auto shrink-0 tabular-nums text-ink-3" title="Cuota restante más baja entre proveedores">
            {lowestPercent}%
          </span>
        )}
      </button>
      <div
        id={bodyId}
        className="grid transition-[grid-template-rows,opacity] duration-300"
        style={{ gridTemplateRows: collapsed ? "0fr" : "1fr", opacity: collapsed ? 0 : 1, transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}
        aria-hidden={collapsed}
        inert={collapsed}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col gap-2 pt-1">
      <ProviderQuotaSection
        title="Antigravity"
        logo={<AntigravityLogo />}
        state={antigravity}
        nowMs={nowMs}
        showGroupTitles
        refreshing={refreshing}
        onRefresh={onRefresh}
      />
      <div className="roam-quota-divider" role="separator" aria-hidden="true" />
      <ProviderQuotaSection
        title="OpenCode Go"
        logo={<OpenCodeLogo />}
        state={opencode}
        nowMs={nowMs}
        showGroupTitles={false}
      />
      <div className="roam-quota-divider" role="separator" aria-hidden="true" />
      <ProviderQuotaSection
        title="WorkBuddy"
        logo={<WorkbuddyLogo />}
        state={workbuddy}
        nowMs={nowMs}
        showGroupTitles={false}
      />
          </div>
        </div>
      </div>
    </section>
  );
}
