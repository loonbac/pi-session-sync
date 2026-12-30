"use client";

import { formatNoticeText } from "../../lib/toast";

export interface InlineAlertProps {
  message: string;
  tone?: "error" | "info";
  role?: "alert" | "status";
  onDismiss?: () => void;
  className?: string;
}

/**
 * Contextual inline alert card for persistent container-scoped states
 * (auth errors, list load failures, unreachable sessions).
 */
export default function InlineAlert({
  message,
  tone = "error",
  role,
  onDismiss,
  className = ""
}: InlineAlertProps) {
  const resolvedRole = role ?? (tone === "error" ? "alert" : "status");
  const containerTone =
    tone === "error"
      ? "border-[color-mix(in_srgb,var(--red)_24%,transparent)] bg-red-tint text-red"
      : "border-line bg-surface text-ink-2";

  return (
    <div
      className={`flex items-center gap-2 rounded-[10px] border px-3 py-2 ${containerTone} ${className}`.trim()}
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
        className="shrink-0"
      >
        <circle cx="12" cy="12" r="9.5" />
        {tone === "error" ? <path d="M12 8v4.5M12 16h.01" /> : <path d="M12 16v-4M12 8h.01" />}
      </svg>
      <p role={resolvedRole} className="min-w-0 flex-1 text-[13px] leading-[1.45]">
        {formatNoticeText(message)}
      </p>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Cerrar aviso"
          className="-mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] opacity-70 transition-opacity hover:opacity-100"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}
