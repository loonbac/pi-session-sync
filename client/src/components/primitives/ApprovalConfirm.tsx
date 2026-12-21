"use client";

/* Confirm prompt (pi-night-shift delivery guard, ctx.ui.confirm) in the
 * Lapsed approval card language: why strip, card with terminal tile, footer
 * with one quiet Decline and one primary Approve; folds to one line once the
 * phone answers. Light/dark through the app tokens. */

function Check() {
  return (
    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

function TerminalTile() {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-inset text-ink-2 shadow-hairline" aria-hidden="true">
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M7 9l3 3-3 3M13 15h4" />
      </svg>
    </span>
  );
}

export default function ApprovalConfirm({
  title,
  message,
  sending = false,
  result,
  onAnswer,
}: {
  title: string;
  message: string;
  sending?: boolean;
  result?: "granted" | "denied" | null;
  onAnswer: (granted: boolean) => void;
}) {
  if (result) {
    return (
      <div className="flex h-9 w-full max-w-[480px] items-center gap-2 px-1 text-[13px] text-ink-3" aria-live="polite">
        <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-hover-2 text-ink-2">
          {result === "granted" ? (
            <Check />
          ) : (
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" aria-hidden="true">
              <path d="M17 7L7 17M7 7l10 10" />
            </svg>
          )}
        </span>
        <span className="min-w-0 truncate">
          {result === "granted" ? "Permiso concedido" : "Permiso rechazado"} · {title}
        </span>
      </div>
    );
  }
  return (
    <div className="flex w-full max-w-[480px] flex-col">
      {/* why strip tucked behind the card's top edge */}
      <div className="mx-4 -mb-2 rounded-t-control bg-inset px-3 pt-[5px] pb-[13px] text-[12px] text-ink-2 shadow-hairline">
        <p className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 font-medium">Permiso</span>
          <span className="opacity-50" aria-hidden="true">·</span>
          <span className="truncate opacity-90">{title}</span>
        </p>
      </div>

      <div role="group" aria-label="Confirmación" className="relative rounded-[12px] bg-surface shadow-card">
        <div className="flex gap-2.5 p-3">
          <TerminalTile />
          <div className="min-w-0 flex-1">
            <p className="text-[14px] leading-[19px] font-medium text-ink">¿Permitir esta acción?</p>
            {message && (
              <pre className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-[8px] bg-field px-2 py-1.5 font-mono text-[12px] leading-[1.5] text-ink-2">{message}</pre>
            )}
          </div>
        </div>

        <div className="flex min-h-[48px] items-center justify-between gap-2 border-t border-line px-3 pt-0.5 pb-2">
          <div className="min-w-0 text-[12.5px] text-ink-3" aria-live="polite">
            {sending ? "Enviando respuesta…" : "Esperando tu respuesta"}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={sending}
              onClick={() => onAnswer(false)}
              className="flex h-8 items-center rounded-control px-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-hover disabled:opacity-40"
            >
              Rechazar
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => onAnswer(true)}
              className="flex h-8 items-center rounded-control bg-accent px-3 text-[13px] font-semibold text-white transition-colors hover:bg-accent-ink disabled:opacity-40"
            >
              Aprobar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
