"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { dismissToast, getToasts, subscribeToasts, type ToastItem, type ToastTone } from "../../lib/toast";

const AUTO_DISMISS_MS: Record<ToastTone, number> = {
  error: 5_000,
  success: 3_500,
  info: 4_000
};

function ToastIcon({ tone }: { tone: ToastTone }) {
  switch (tone) {
    case "error":
      return (
        <span
          aria-hidden="true"
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-red-tint text-red"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9.5" />
            <path d="M12 8v4.5M12 16h.01" />
          </svg>
        </span>
      );
    case "success":
      return (
        <span
          aria-hidden="true"
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-green-tint text-green"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6L9 17l-5-5" />
          </svg>
        </span>
      );
    case "info":
      return (
        <span
          aria-hidden="true"
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-inset text-ink-2"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9.5" />
            <path d="M12 16v-4M12 8h.01" />
          </svg>
        </span>
      );
  }
}

function borderClass(tone: ToastTone): string {
  switch (tone) {
    case "error":
      return "border-[color-mix(in_srgb,var(--red)_28%,var(--line))]";
    case "success":
      return "border-[color-mix(in_srgb,var(--green)_28%,var(--line))]";
    case "info":
      return "border-line";
  }
}

function ToastCard({ toast }: { toast: ToastItem }) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismissToast(toast.id), AUTO_DISMISS_MS[toast.tone]);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.tone, paused]);

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`anim-panel-enter pointer-events-auto flex items-start gap-2.5 rounded-[12px] border ${borderClass(toast.tone)} bg-[color-mix(in_srgb,var(--surface)_92%,transparent)] px-3.5 py-2.5 shadow-raised backdrop-blur-md`}
    >
      <ToastIcon tone={toast.tone} />
      <p
        role={toast.tone === "error" ? "alert" : "status"}
        className="min-w-0 flex-1 text-[13px] leading-[1.45] text-ink"
      >
        {toast.message}
      </p>
      <button
        type="button"
        onClick={() => dismissToast(toast.id)}
        aria-label="Cerrar notificación"
        className="-mr-1 -mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-ink-3 transition-colors hover:bg-hover hover:text-ink"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}

/**
 * Floating notification stack anchored at top-right on desktop and top-center
 * (respecting safe-area-inset-top) on mobile.
 */
export default function ToastViewport() {
  const items = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50 flex flex-col gap-2 sm:left-auto sm:right-4 sm:top-4 sm:w-[360px]"
    >
      {items.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
