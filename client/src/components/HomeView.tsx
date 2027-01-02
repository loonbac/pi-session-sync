"use client";

import { useEffect, useRef, useState } from "react";
import { authHeaders } from "../lib/auth-headers";
import homeWallpaperUrl from "../assets/home-wallpaper.webp";
import TokenUsagePanel from "./TokenUsagePanel";
import ApprovalCard, { type ApprovalQuestion } from "./primitives/ApprovalCard";
import ApprovalConfirm, {
  canRespondToConfirm,
  type ApprovalConfirmState
} from "./primitives/ApprovalConfirm";

/**
 * Inicio: home screen of the PWA, in the shape of a chat landing — centered
 * greeting, one composer pill, mode chips below. Typing and sending starts
 * the free (workspace-less) agent when needed and posts the first message;
 * the session then opens in the normal ChatView. The free-agent session
 * never appears in the rail workspace panel; it is reachable only here.
 *
 * Approvals awaiting an answer show as an inline answering queue at the top
 * of Notificaciones: answer the active one and the next takes its place.
 * Plain notifications (done/error/plugin/app) list below and swipe away.
 */

export interface HomeNotification {
  id: string;
  at: number;
  title: string;
  body: string;
  sessionId?: string;
  kind?: string;
}

export interface HomeAgentInfo {
  sessionId: string | null;
  live: boolean;
  conversations?: Array<{
    sessionId: string;
    live: boolean;
    name?: string;
    updatedAt?: number;
    mode?: "persistent" | "close-on-switch";
  }>;
}

export type HomeConversationMode = "persistent" | "close-on-switch";

export interface HomeConversation {
  sessionId: string;
  name: string;
  live?: boolean;
  mode?: HomeConversationMode;
  /** Last activity, ms epoch. */
  at: number;
}

export interface HomePendingApproval {
  sessionId: string;
  sessionName: string;
  approval: {
    id: string;
    kind: string;
    summary: string;
    message?: string;
    questions?: ApprovalQuestion[];
  };
}

const conversationDate = new Intl.DateTimeFormat("es", { day: "numeric", month: "short" });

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
): Promise<{ ok: boolean }> {
  try {
    const response = await fetch("./answer", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(token) },
      body: JSON.stringify({ sessionId, text })
    });
    return { ok: response.ok };
  } catch {
    return { ok: false };
  }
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

function QueueConfirmItem({
  pending,
  token,
  onAnswered,
  onNotice
}: {
  pending: HomePendingApproval;
  token: string;
  onAnswered: () => void;
  onNotice: (message: string) => void;
}) {
  const [state, setState] = useState<ApprovalConfirmState>({ kind: "idle" });

  useEffect(() => {
    setState({ kind: "idle" });
  }, [pending.approval.id]);

  const answer = async (granted: boolean) => {
    if (!canRespondToConfirm(state)) return;
    setState({ kind: "sending" });
    const result = await postAnswer(pending.sessionId, granted ? "Yes" : "No", token);
    if (!result.ok) {
      onNotice("no se pudo responder el permiso (esa sesión no tiene canal de control abierto)");
      setState({ kind: "idle" });
      return;
    }
    onAnswered();
  };

  return (
    <ApprovalConfirm
      variant="inline"
      title={pending.approval.summary}
      message={pending.approval.message ?? ""}
      state={state}
      onAnswer={(granted) => void answer(granted)}
    />
  );
}

function QueueQuestionItem({
  pending,
  token,
  onAnswered,
  onNotice
}: {
  pending: HomePendingApproval;
  token: string;
  onAnswered: () => void;
  onNotice: (message: string) => void;
}) {
  const questions = pending.approval.questions ?? [];
  return (
    <ApprovalCard
      key={pending.approval.id}
      variant="inline"
      questions={questions}
      onSubmitted={(answers, customAnswers) => {
        const text = formatAnswerText(questions, answers, customAnswers);
        if (!text) {
          onNotice("elige una opción o escribe una respuesta para responder");
          return;
        }
        void postAnswer(pending.sessionId, text, token).then((result) => {
          if (!result.ok) {
            onNotice("no llegó la respuesta a la sesión — inténtalo de nuevo");
            return;
          }
          onAnswered();
        });
      }}
    />
  );
}

export default function HomeView({
  token,
  conversations,
  pendingApprovals,
  notifications,
  onOpenSession,
  onSetConversationMode,
  onNewWorkspace,
  onOpenEngram,
  onNotice
}: {
  token: string;
  conversations: HomeConversation[];
  pendingApprovals: HomePendingApproval[];
  notifications: HomeNotification[];
  onOpenSession: (sessionId: string) => void;
  onSetConversationMode?: (sessionId: string, mode: HomeConversationMode) => void;
  onNewWorkspace: () => void;
  onOpenEngram: () => void;
  onNotice: (message: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [starting, setStarting] = useState(false);
  const canSend = draft.trim().length > 0 && !starting;

  const [answeredKeys, setAnsweredKeys] = useState<Set<string>>(new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<{ id: string; dx: number } | null>(null);
  const dragStartRef = useRef<{ id: string; x: number } | null>(null);

  const approvalKey = (pending: HomePendingApproval) => `${pending.sessionId}:${pending.approval.id}`;
  const queue = pendingApprovals.filter((pending) => !answeredKeys.has(approvalKey(pending)));
  const activeApproval = queue[0];
  const feedNotifications = notifications.filter(
    (notification) =>
      notification.kind !== "approval" && notification.kind !== "done" && !dismissedIds.has(notification.id)
  );

  const markAnswered = (pending: HomePendingApproval) => {
    setAnsweredKeys((current) => new Set(current).add(approvalKey(pending)));
  };

  const dismissNotification = (id: string) => {
    setDismissedIds((current) => new Set(current).add(id));
  };

  // "fresh" starts a brand-new free conversation (the hero composer);
  // "latest" resumes the most recent one (the Continuar chip / history).
  const openHomeAgent = async (mode: "fresh" | "latest", resumeSessionId?: string) => {
    const response = await fetch("./home-agent/start", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(token) },
      body: JSON.stringify(
        resumeSessionId ? { resumeSessionId } : mode === "fresh" ? { fresh: true } : {}
      )
    });
    if (!response.ok) throw new Error(`home-agent ${response.status}`);
    const data = (await response.json()) as { sessionId?: unknown };
    if (typeof data.sessionId !== "string" || data.sessionId.length === 0) {
      throw new Error("home-agent sin sesión");
    }
    const sessionId = data.sessionId;
    const text = draft.trim();
    if (text) {
      const sendResponse = await fetch("./send", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) },
        body: JSON.stringify({ sessionId, message: text })
      });
      if (!sendResponse.ok) throw new Error(`send ${sendResponse.status}`);
    }
    onOpenSession(sessionId);
  };

  const submit = () => {
    if (!canSend) return;
    setStarting(true);
    void openHomeAgent("fresh")
      .catch(() => onNotice("no se pudo iniciar el agente de Inicio"))
      .finally(() => setStarting(false));
  };

  const resumeConversation = (sessionId: string) => {
    if (starting) return;
    setStarting(true);
    void openHomeAgent("latest", sessionId)
      .catch(() => onNotice("no se pudo reanudar la conversación anterior"))
      .finally(() => setStarting(false));
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      style={{
        backgroundImage:
          "radial-gradient(ellipse 62% 52% at 50% 42%, color-mix(in srgb, var(--accent) 15%, transparent), transparent 72%)"
      }}
    >
      <div className="flex min-h-full w-full flex-col items-center px-4 py-3 sm:px-6 sm:py-4">
       <div className="relative m-auto flex w-full max-w-[46rem] flex-col items-center">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-0 h-[560px] max-h-[72vh] overflow-hidden"
          style={{
            maskImage:
              "radial-gradient(ellipse 105% 85% at 50% 16%, black 32%, transparent 76%)",
            WebkitMaskImage:
              "radial-gradient(ellipse 105% 85% at 50% 16%, black 32%, transparent 76%)"
          }}
        >
          <img
            src={homeWallpaperUrl}
            alt=""
            className="h-full w-full object-cover object-[30%_16%] opacity-50"
          />
        </div>
       <div className="relative z-10 flex w-full flex-col items-center">
        <section aria-label="Agente libre" className="relative flex w-full flex-col items-center">
          <h1 className="text-center text-[26px] font-light tracking-[-0.01em] text-ink sm:text-[34px]">
            ¿Por dónde empezamos?
          </h1>
          <form
            className="mt-5 flex w-full items-center gap-2 rounded-[28px] border border-line bg-surface py-2 pl-5 pr-2 shadow-card transition-colors focus-within:border-line-strong"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <input
              type="text"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Preguntarle al agente…"
              aria-label="Preguntarle al agente"
              className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
            />
            <button
              type="submit"
              aria-label="Enviar"
              disabled={!canSend}
              className="btn-spring flex size-9 shrink-0 items-center justify-center rounded-full"
              style={{
                background: canSend ? "var(--ink)" : "var(--line-strong)",
                color: canSend ? "var(--surface)" : "var(--ink-2)"
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
            </button>
          </form>
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
            <span
              aria-current="true"
              className="rounded-full border border-line bg-surface px-3.5 py-1.5 text-[13px] font-medium text-ink shadow-card"
            >
              Chat
            </span>
            <button
              type="button"
              onClick={onNewWorkspace}
              className="btn-spring rounded-full border border-line bg-surface px-3.5 py-1.5 text-[13px] font-medium text-ink-2 shadow-card hover:text-ink"
            >
              Nuevo workspace
            </button>
            <button
              type="button"
              onClick={onOpenEngram}
              className="btn-spring rounded-full border border-line bg-surface px-3.5 py-1.5 text-[13px] font-medium text-ink-2 shadow-card hover:text-ink"
            >
              Memoria Engram
            </button>
          </div>
        </section>
        <TokenUsagePanel token={token} startCollapsed={queue.length > 0 || feedNotifications.length > 0} />
        {conversations.length > 0 && (
          <section aria-label="Conversaciones anteriores" className="mt-8 w-full">
            <h2 className="text-[13px] font-medium text-ink-3">Conversaciones anteriores</h2>
            <ul className="mt-2 flex flex-col">
              {conversations.map((conversation) => (
                <li
                  key={conversation.sessionId}
                  className="group flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] px-2.5 py-2 transition-colors hover:bg-hover"
                >
                  <button
                    type="button"
                    onClick={() =>
                      conversation.live === false
                        ? resumeConversation(conversation.sessionId)
                        : onOpenSession(conversation.sessionId)
                    }
                    className="flex min-w-0 flex-1 basis-48 items-center justify-between gap-3 py-0.5 text-left transition-colors"
                  >
                    <span className="min-w-0 truncate text-[14.5px] text-ink">{conversation.name}</span>
                    <span className="shrink-0 text-[12.5px] tabular-nums text-ink-3">
                      {conversationDate.format(new Date(conversation.at))}
                    </span>
                  </button>
                  {onSetConversationMode && (
                    <div className="ml-auto flex shrink-0 items-center gap-1" role="group" aria-label={`Modo de la sesión ${conversation.name}`}>
                      <button
                        type="button"
                        aria-pressed={(conversation.mode ?? "persistent") === "persistent"}
                        onClick={() => onSetConversationMode(conversation.sessionId, "persistent")}
                        title="Mantener la sesión activa siempre (por defecto)"
                        className={`inline-flex min-h-9 items-center rounded-full px-2.5 text-[11px] font-medium transition-colors sm:min-h-8 ${
                          (conversation.mode ?? "persistent") === "persistent"
                            ? "bg-green-tint text-green"
                            : "text-ink-3 hover:bg-hover hover:text-ink"
                        }`}
                      >
                        Persistente
                      </button>
                      <button
                        type="button"
                        aria-pressed={(conversation.mode ?? "persistent") === "close-on-switch"}
                        onClick={() => onSetConversationMode(conversation.sessionId, "close-on-switch")}
                        title="Cerrar esta sesión al cambiar a otra"
                        className={`inline-flex min-h-9 items-center rounded-full px-2.5 text-[11px] font-medium transition-colors sm:min-h-8 ${
                          (conversation.mode ?? "persistent") === "close-on-switch"
                            ? "bg-orange-tint text-orange"
                            : "text-ink-3 hover:bg-hover hover:text-ink"
                        }`}
                      >
                        Cerrar al cambiar
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {(queue.length > 0 || feedNotifications.length > 0) && (
          <section
            aria-label="Notificaciones"
            className="mt-8 w-full rounded-[12px] border border-line bg-surface p-4 shadow-card"
          >
            <h2 className="text-[15px] font-medium text-ink">Notificaciones</h2>
            {activeApproval && (
              <div key={approvalKey(activeApproval)} className="anim-panel-enter mt-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-[12.5px] font-medium text-ink-2">
                    {activeApproval.sessionName} necesita tu respuesta
                  </p>
                  <span className="shrink-0 text-[12px] tabular-nums text-ink-3">
                    1 de {queue.length} en espera
                  </span>
                </div>
                {activeApproval.approval.kind === "confirm" ? (
                  <QueueConfirmItem
                    pending={activeApproval}
                    token={token}
                    onAnswered={() => markAnswered(activeApproval)}
                    onNotice={onNotice}
                  />
                ) : activeApproval.approval.questions && activeApproval.approval.questions.length > 0 ? (
                  <QueueQuestionItem
                    pending={activeApproval}
                    token={token}
                    onAnswered={() => markAnswered(activeApproval)}
                    onNotice={onNotice}
                  />
                ) : (
                  <div className="rounded-[8px] border border-line bg-inset px-2.5 py-2 text-[12.5px] text-ink-2">
                    <span className="block">{activeApproval.approval.summary}</span>
                    <button
                      type="button"
                      onClick={() => onOpenSession(activeApproval.sessionId)}
                      className="btn-spring mt-1 rounded-[8px] px-2 py-1 text-[12px] font-medium text-ink-3 hover:bg-hover hover:text-ink"
                    >
                      Abrir
                    </button>
                  </div>
                )}
              </div>
            )}
            {feedNotifications.length > 0 && (
              <ul className={`flex max-h-[34vh] flex-col overflow-y-auto overscroll-contain pr-1 ${activeApproval ? "mt-3" : "mt-1"}`}>
                {feedNotifications.map((notification) => (
                  <li
                    key={notification.id}
                    data-notification-id={notification.id}
                    className="touch-pan-y border-t border-line py-2.5 first:border-t-0 first:pt-1.5"
                    style={
                      drag?.id === notification.id
                        ? { transform: `translateX(${drag.dx}px)`, opacity: drag.dx === 0 ? 1 : 0.6 }
                        : { transition: "transform 180ms ease, opacity 180ms ease" }
                    }
                    onPointerDown={(event) => {
                      dragStartRef.current = { id: notification.id, x: event.clientX };
                      setDrag({ id: notification.id, dx: 0 });
                    }}
                    onPointerMove={(event) => {
                      const start = dragStartRef.current;
                      if (!start || start.id !== notification.id) return;
                      setDrag({ id: notification.id, dx: event.clientX - start.x });
                    }}
                    onPointerUp={() => {
                      const current = dragStartRef.current;
                      dragStartRef.current = null;
                      const dx = current && drag?.id === notification.id ? drag.dx : 0;
                      setDrag(null);
                      if (Math.abs(dx) > 72) dismissNotification(notification.id);
                    }}
                    onPointerCancel={() => {
                      dragStartRef.current = null;
                      setDrag(null);
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[13.5px] font-medium text-ink">{notification.title}</p>
                        {notification.body !== "" && (
                          <p className="mt-0.5 truncate text-[12.5px] text-ink-2">{notification.body}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 pt-0.5">
                        <span className="text-[12px] tabular-nums text-ink-3">
                          {formatTime(notification.at)}
                        </span>
                        {notification.sessionId && (
                          <button
                            type="button"
                            onClick={() => onOpenSession(notification.sessionId as string)}
                            className="btn-spring rounded-[8px] px-2 py-1 text-[12px] font-medium text-ink-3 hover:bg-hover hover:text-ink"
                          >
                            Abrir
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Descartar notificación"
                          onClick={() => dismissNotification(notification.id)}
                          className="btn-spring flex size-7 items-center justify-center rounded-full text-ink-3 hover:bg-hover hover:text-ink"
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
       </div>
       </div>
      </div>
    </div>
  );
}
