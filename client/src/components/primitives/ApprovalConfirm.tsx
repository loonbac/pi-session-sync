"use client";

/* Confirm prompt (pi-night-shift delivery guard, ctx.ui.confirm) in the
 * Lapsed approval card language: why strip, card with terminal tile, footer
 * with one quiet Decline and one primary Approve; folds to one line once the
 * phone answers. Centered above the prompt bar, light/dark via app tokens. */

function Check() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

function TerminalTile() {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-inset text-ink-2 shadow-hairline" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M7 9l3 3-3 3M13 15h4" />
      </svg>
    </span>
  );
}

export type ApprovalConfirmState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "resolved"; decision: "granted" | "denied" };

export function canRespondToConfirm(state: ApprovalConfirmState): boolean {
  return state.kind === "idle";
}

export function confirmStatusText(state: ApprovalConfirmState): string {
  switch (state.kind) {
    case "idle":
      return "Esperando tu respuesta";
    case "sending":
      return "Enviando respuesta…";
    case "resolved":
      return state.decision === "granted" ? "Permiso concedido" : "Permiso rechazado";
  }
}

export default function ApprovalConfirm({
  title,
  message,
  state = { kind: "idle" },
  onAnswer,
  variant,
}: {
  title: string;
  message: string;
  state?: ApprovalConfirmState;
  onAnswer: (granted: boolean) => void;
  variant?: string;
}) {
  const inline = variant === "inline";
  if (state.kind === "resolved") {
    return (
      <div className={inline ? "flex h-10 w-full items-center gap-2 px-2 text-[13px] text-ink-3" : "mx-auto flex h-10 w-full max-w-[520px] items-center justify-center gap-2 px-2 text-[13px] text-ink-3"} aria-live="polite">
        <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-hover-2 text-ink-2">
          {state.decision === "granted" ? (
            <Check />
          ) : (
            <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" aria-hidden="true">
              <path d="M17 7L7 17M7 7l10 10" />
            </svg>
          )}
        </span>
        <span className="min-w-0 truncate">
          {confirmStatusText(state)} · {title}
        </span>
      </div>
    );
  }

  const sending = state.kind === "sending";

  return (
    <div className={inline ? "flex w-full flex-col" : "mx-auto flex w-full max-w-[520px] flex-col"}>
      <div role="group" aria-label="Confirmación" className={inline ? "anim-panel-enter relative overflow-hidden" : "anim-panel-enter relative overflow-hidden rounded-[12px] bg-surface shadow-card ring-1 ring-line"}>
        <div className={inline ? "hidden" : "flex min-w-0 items-center gap-1.5 border-b border-line bg-inset px-3.5 py-2 text-[12px] text-ink-2"}>
          <span className="shrink-0 font-medium">Permiso</span>
          <span className="opacity-50" aria-hidden="true">·</span>
          <span className="truncate opacity-90">{title}</span>
        </div>
        <div className={inline ? "flex gap-3" : "flex gap-3 p-3.5"}>
          <TerminalTile />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] leading-[20px] font-medium text-ink">¿Permitir esta acción?</p>
            {message && (
              <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-[8px] bg-field px-2.5 py-2 font-mono text-[12.5px] leading-[1.55] text-ink-2">{message}</pre>
            )}
          </div>
        </div>

        <div className={inline ? "flex min-h-[52px] items-center justify-between gap-3 py-2" : "flex min-h-[52px] items-center justify-between gap-3 border-t border-line px-3.5 py-2"}>
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink-3" aria-live="polite">
            <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span className="truncate">{confirmStatusText(state)}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={sending}
              onClick={() => onAnswer(false)}
              className="btn-spring flex h-8 items-center rounded-[8px] px-3 text-[13px] font-medium text-ink-2 hover:bg-hover disabled:opacity-40"
            >
              Rechazar
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => onAnswer(true)}
              className="btn-spring flex h-8 items-center rounded-[8px] bg-accent px-3.5 text-[13px] font-semibold text-white hover:bg-accent-ink disabled:opacity-40"
            >
              Aprobar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
