"use client";

import { useCallback, useEffect, useState } from "react";
import ApprovalCard, { type ApprovalQuestion } from "./primitives/ApprovalCard";
import ApprovalConfirm, {
  canRespondToConfirm,
  type ApprovalConfirmState
} from "./primitives/ApprovalConfirm";
import { authHeaders } from "../lib/auth-headers";

/**
 * Bandeja global de aprobaciones pendientes en el rail: permite responder las
 * preguntas de CUALQUIER sesión sin abrirla. Reutiliza ApprovalCard y
 * ApprovalConfirm (mismos componentes que el chat) y publica el mismo texto
 * que el chat en POST ./answer. También muestra las auto-respuestas recientes
 * que el daemon auditó (GET ./autoanswers).
 */

export interface InboxApproval {
  id: string;
  kind: string;
  summary: string;
  message?: string;
  askedAt: number;
  questions?: ApprovalQuestion[];
}

export interface InboxSession {
  sessionId: string;
  name: string;
  approvals: InboxApproval[];
}

export interface AutoAnswerEntry {
  sessionId: string;
  approvalId: string;
  summary: string;
  chosenText: string;
  at: number;
}

function sessionLabel(session: InboxSession): string {
  const name = (session.name || "").trim();
  return name && name.toLowerCase() !== "unnamed" ? name : session.sessionId;
}

function formatAnswerText(
  questions: ApprovalQuestion[],
  answers: Record<number, number[]>,
  customAnswers: Record<number, string>
): string {
  const lines: string[] = [];
  questions.forEach((question, index) => {
    const labels = (answers[index] ?? [])
      .map((optionIndex) => question.options[optionIndex])
      .filter(Boolean);
    const custom = customAnswers?.[index]?.trim();
    const parts = [...labels, ...(custom ? [custom] : [])];
    if (parts.length > 0) lines.push(`${question.q}: ${parts.join(", ")}`);
  });
  return lines.join("\n");
}

function formatTime(at: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (seconds < 60) return "ahora";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

async function postAnswer(
  sessionId: string,
  text: string,
  token: string
): Promise<{ ok: boolean; status?: number }> {
  try {
    const response = await fetch("./answer", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(token) },
      body: JSON.stringify({ sessionId, text })
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false };
  }
}

function InboxConfirmItem({
  sessionId,
  approval,
  token,
  onNotice
}: {
  sessionId: string;
  approval: InboxApproval;
  token: string;
  onNotice: (message: string) => void;
}) {
  const [state, setState] = useState<ApprovalConfirmState>({ kind: "idle" });

  useEffect(() => {
    setState({ kind: "idle" });
  }, [approval.id]);

  const answer = async (granted: boolean) => {
    if (!canRespondToConfirm(state)) return;
    setState({ kind: "sending" });
    const result = await postAnswer(sessionId, granted ? "Yes" : "No", token);
    if (!result.ok) {
      onNotice("no se pudo responder el permiso (esa sesión no tiene canal de control abierto)");
      setState({ kind: "idle" });
      return;
    }
    setState({ kind: "resolved", decision: granted ? "granted" : "denied" });
  };

  return (
    <ApprovalConfirm
      title={approval.summary}
      message={approval.message ?? ""}
      state={state}
      onAnswer={(granted) => void answer(granted)}
    />
  );
}

function InboxQuestionItem({
  sessionId,
  approval,
  token,
  onNotice
}: {
  sessionId: string;
  approval: InboxApproval;
  token: string;
  onNotice: (message: string) => void;
}) {
  const questions = approval.questions ?? [];
  return (
    <ApprovalCard
      key={approval.id}
      questions={questions}
      onSubmitted={(answers, customAnswers) => {
        const text = formatAnswerText(questions, answers, customAnswers);
        if (!text) {
          onNotice("elige una opción o escribe una respuesta para responder");
          return;
        }
        void postAnswer(sessionId, text, token).then((result) => {
          if (!result.ok) {
            onNotice("no llegó la respuesta a la sesión — inténtalo de nuevo");
          }
        });
      }}
    />
  );
}

export default function PendingInbox({
  sessions,
  token,
  onOpenSession,
  onNotice = () => {}
}: {
  sessions: InboxSession[];
  token: string;
  onOpenSession: (sessionId: string) => void;
  onNotice?: (message: string) => void;
}) {
  const withPending = sessions.filter((session) => session.approvals.length > 0);
  const total = withPending.reduce((sum, session) => sum + session.approvals.length, 0);
  const [showAutoAnswers, setShowAutoAnswers] = useState(false);
  const [autoAnswers, setAutoAnswers] = useState<AutoAnswerEntry[]>([]);
  const [autoAnswersError, setAutoAnswersError] = useState("");

  const loadAutoAnswers = useCallback(async () => {
    try {
      const response = await fetch("./autoanswers", { headers: authHeaders(token) });
      if (!response.ok) {
        setAutoAnswersError("no se pudieron cargar las auto-respuestas");
        return;
      }
      const data = (await response.json()) as unknown;
      setAutoAnswers(Array.isArray(data) ? (data as AutoAnswerEntry[]) : []);
      setAutoAnswersError("");
    } catch {
      setAutoAnswersError("sin conexión — no se pudieron cargar las auto-respuestas");
    }
  }, [token]);

  useEffect(() => {
    if (!showAutoAnswers) return;
    void loadAutoAnswers();
    const timer = setInterval(() => void loadAutoAnswers(), 5000);
    return () => clearInterval(timer);
  }, [showAutoAnswers, loadAutoAnswers]);

  if (total === 0 && autoAnswers.length === 0) {
    return null;
  }

  return (
    <section aria-label="Pendientes" className="mx-2.5 mb-2 rounded-[10px] border border-line bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 text-[12px] font-medium text-ink-2">
        <span>Pendientes · {total}</span>
      </div>
      {total > 0 && (
        // No outer scroll region: the rail already scrolls. Each approval
        // card gets its own bounded scroll area below so it is never
        // clipped mid-options by the inbox container.
        <div className="p-2">
          {withPending.map((session) => (
            <div key={session.sessionId} className="mb-3 last:mb-0">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[12px] font-medium text-ink-2">
                  {sessionLabel(session)}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenSession(session.sessionId)}
                  className="btn-spring shrink-0 rounded-[8px] px-2 py-1 text-[12px] font-medium text-ink-3 hover:bg-hover hover:text-ink"
                >
                  Abrir
                </button>
              </div>
              <div className="flex flex-col gap-2">
                {session.approvals.map((approval) => (
                  <div
                    key={approval.id}
                    className="max-h-[46dvh] overflow-y-auto overscroll-contain rounded-[10px]"
                  >
                    {approval.kind === "confirm" ? (
                      <InboxConfirmItem
                        sessionId={session.sessionId}
                        approval={approval}
                        token={token}
                        onNotice={onNotice}
                      />
                    ) : approval.questions && approval.questions.length > 0 ? (
                      <InboxQuestionItem
                        sessionId={session.sessionId}
                        approval={approval}
                        token={token}
                        onNotice={onNotice}
                      />
                    ) : (
                      <div className="rounded-[8px] border border-line bg-inset px-2.5 py-2 text-[12.5px] text-ink-2">
                        <span className="block truncate">{approval.summary}</span>
                        <button
                          type="button"
                          onClick={() => onOpenSession(session.sessionId)}
                          className="btn-spring mt-1 rounded-[8px] px-2 py-1 text-[12px] font-medium text-ink-3 hover:bg-hover hover:text-ink"
                        >
                          Abrir
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="border-t border-line px-2 py-1.5">
        <button
          type="button"
          aria-expanded={showAutoAnswers}
          onClick={() => setShowAutoAnswers((current) => !current)}
          className="btn-spring w-full rounded-[8px] px-2 py-1 text-left text-[12px] font-medium text-ink-3 hover:bg-hover hover:text-ink"
        >
          Auto-respondidas
        </button>
        {showAutoAnswers && (
          <div className="mt-1 max-h-[30vh] overflow-y-auto">
            {autoAnswersError !== "" && (
              <p className="px-1 py-1 text-[12px] text-ink-3">{autoAnswersError}</p>
            )}
            {autoAnswers.length === 0 && autoAnswersError === "" && (
              <p className="px-1 py-1 text-[12px] text-ink-3">Sin auto-respuestas recientes.</p>
            )}
            {autoAnswers.map((entry, index) => (
              <div
                key={`${entry.sessionId}-${entry.approvalId}-${entry.at}-${index}`}
                className="border-t border-line px-1 py-1.5 text-[12px] text-ink-2 first:border-t-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium">{entry.summary}</span>
                  <span className="shrink-0 text-ink-3">{formatTime(entry.at)}</span>
                </div>
                <div className="truncate text-ink-3">{entry.chosenText}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
