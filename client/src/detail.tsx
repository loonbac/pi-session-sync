import { useState } from "react";

export interface DetailApproval {
  id: string;
  kind: string;
  summary: string;
  askedAt: number;
}

export interface DetailSession {
  sessionId: string;
  name: string;
  cwd: string;
  provider: string;
  model: string;
  activity: string;
  approvals: DetailApproval[];
}

type SendState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent" }
  | { kind: "closed" }
  | { kind: "failed"; status: string };

/**
 * Session detail: who it is, what it waits on, and an honest composer.
 *
 * Deliberately not the scripted chat component: its replies are staged on
 * timers, while ours travel to a live session and may never come back. Every
 * visible state here names a real outcome — delivered, closed, timeout or
 * offline — instead of performing one.
 */
export default function SessionDetail({
  session,
  token,
  onBack
}: {
  session: DetailSession;
  token: string;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sendState, setSendState] = useState<SendState>({ kind: "idle" });

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setSendState({ kind: "sending" });
    try {
      const response = await fetch("./send", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionId: session.sessionId, message: text })
      });
      if (response.ok) {
        setDraft("");
        setSendState({ kind: "sent" });
      } else if (response.status === 404) {
        setSendState({ kind: "closed" });
      } else {
        setSendState({ kind: "failed", status: `http ${response.status}` });
      }
    } catch {
      setSendState({ kind: "failed", status: "sin conexión" });
    }
  };

  return (
    <div className="flex w-full flex-col gap-2.5">
      <button
        type="button"
        onClick={onBack}
        className="flex w-fit items-center gap-1 rounded-control px-2 py-1 text-[12.5px] text-ink-3 transition-colors duration-100 hover:bg-hover hover:text-ink"
      >
        ← spaces
      </button>

      <div className="rounded-card bg-surface p-3 shadow-card">
        <h2 className="text-[15px] font-semibold text-ink">{session.name || session.sessionId}</h2>
        <p className="mt-0.5 font-mono text-[11.5px] text-ink-3 tabular-nums">
          {(session.provider ? `${session.provider}/` : "") + (session.model || "—")}
        </p>
        <p className="mt-0.5 truncate font-mono text-[11.5px] text-ink-3">{session.cwd || ""}</p>
      </div>

      {session.approvals.length > 0 && (
        <div className="rounded-card bg-surface p-3 shadow-card">
          <h3 className="text-[12px] font-semibold text-ink">
            pendientes ({session.approvals.length})
          </h3>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {session.approvals.map((approval) => (
              <li
                key={approval.id}
                className="rounded-control bg-field px-2.5 py-1.5 text-[13px] text-ink"
              >
                {approval.summary || approval.kind}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-card bg-surface p-3 shadow-card">
        <textarea
          value={draft}
          rows={3}
          placeholder={`mensaje para ${session.name || session.sessionId}`}
          aria-label="Mensaje para la sesión"
          onChange={(event) => setDraft(event.target.value)}
          className="min-h-4.5 w-full bg-transparent text-[13px] leading-[1.4] text-ink outline-none placeholder:text-ink-3"
        />
        <div className="mt-2 flex items-center justify-end gap-2">
          {sendState.kind === "sent" && (
            <span className="text-[12px] text-ink-2">enviado — llega como turno nuevo</span>
          )}
          {sendState.kind === "closed" && (
            <span className="text-[12px] text-ink-2">esa sesión ya no está abierta</span>
          )}
          {sendState.kind === "failed" && (
            <span className="text-[12px] text-ink-2">no se pudo enviar ({sendState.status})</span>
          )}
          <button
            type="button"
            disabled={draft.trim().length === 0 || sendState.kind === "sending"}
            onClick={send}
            className="flex h-[27px] items-center rounded-full bg-ink px-3 text-[13px] text-canvas transition-[transform,opacity] duration-150 enabled:active:scale-[0.96] disabled:opacity-50"
          >
            {sendState.kind === "sending" ? "enviando…" : "enviar"}
          </button>
        </div>
      </div>
    </div>
  );
}
