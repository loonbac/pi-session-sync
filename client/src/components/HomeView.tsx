"use client";

import { useState } from "react";
import { authHeaders } from "../lib/auth-headers";

/**
 * Inicio: home screen of the PWA, in the shape of a chat landing — centered
 * greeting, one composer pill, mode chips below. Typing and sending starts
 * the free (workspace-less) agent when needed and posts the first message;
 * the session then opens in the normal ChatView. The free-agent session
 * never appears in the rail workspace panel; it is reachable only here.
 * Notifications live below the composer and render only when there are any.
 */

export interface HomeNotification {
  id: string;
  at: number;
  title: string;
  body: string;
  sessionId?: string;
}

export interface HomeAgentInfo {
  sessionId: string | null;
  live: boolean;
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

export default function HomeView({
  token,
  homeAgent,
  notifications,
  onOpenSession,
  onNotice
}: {
  token: string;
  homeAgent: HomeAgentInfo;
  notifications: HomeNotification[];
  onOpenSession: (sessionId: string) => void;
  onNotice: (message: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [starting, setStarting] = useState(false);
  const canSend = draft.trim().length > 0 && !starting;

  const openHomeAgent = async () => {
    let sessionId = homeAgent.sessionId;
    if (!homeAgent.live) {
      const response = await fetch("./home-agent/start", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) }
      });
      if (!response.ok) throw new Error(`home-agent ${response.status}`);
      const data = (await response.json()) as { sessionId?: unknown };
      if (typeof data.sessionId !== "string" || data.sessionId.length === 0) {
        throw new Error("home-agent sin sesión");
      }
      sessionId = data.sessionId;
    }
    if (!sessionId) throw new Error("home-agent sin sesión");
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
    void openHomeAgent()
      .catch(() => onNotice("no se pudo iniciar el agente de Inicio"))
      .finally(() => setStarting(false));
  };

  const continueConversation = () => {
    if (starting || !homeAgent.sessionId) return;
    setStarting(true);
    void openHomeAgent()
      .catch(() => onNotice("no se pudo abrir el agente de Inicio"))
      .finally(() => setStarting(false));
  };

  return (
    <div
      className="flex min-h-0 flex-1 overflow-y-auto"
      style={{
        backgroundImage:
          "radial-gradient(ellipse 62% 52% at 50% 42%, color-mix(in srgb, var(--accent) 15%, transparent), transparent 72%)"
      }}
    >
      <div className="m-auto flex w-full max-w-[46rem] flex-col items-center px-4 py-10 sm:px-6">
        <section aria-label="Agente libre" className="flex w-full flex-col items-center">
          <h1 className="text-center text-[26px] font-light tracking-[-0.01em] text-ink sm:text-[34px]">
            ¿Por dónde empezamos?
          </h1>
          <form
            className="mt-7 flex w-full items-center gap-2 rounded-[28px] border border-line bg-surface py-2 pl-5 pr-2 shadow-card transition-colors focus-within:border-line-strong"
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
          <div className="mt-3.5 flex items-center justify-center gap-2">
            <span
              aria-current="true"
              className="rounded-full border border-line bg-surface px-3.5 py-1.5 text-[13px] font-medium text-ink shadow-card"
            >
              Chat
            </span>
            {homeAgent.live && (
              <button
                type="button"
                disabled={starting}
                onClick={continueConversation}
                className="btn-spring rounded-full border border-line bg-surface px-3.5 py-1.5 text-[13px] font-medium text-ink-2 shadow-card hover:text-ink disabled:opacity-50"
              >
                Continuar conversación
              </button>
            )}
          </div>
          <p className="mt-4 max-w-[34rem] text-center text-[12.5px] leading-[1.5] text-ink-3">
            El agente libre no pertenece a ningún workspace: no aparece en el panel lateral y su
            conversación sigue aquí aunque cambies de proyecto.
          </p>
        </section>
        {notifications.length > 0 && (
          <section
            aria-label="Notificaciones"
            className="mt-8 w-full rounded-[12px] border border-line bg-surface p-4 shadow-card"
          >
            <h2 className="text-[15px] font-medium text-ink">Notificaciones</h2>
            <ul className="mt-1 flex flex-col">
              {notifications.map((notification) => (
                <li
                  key={notification.id}
                  className="flex items-start justify-between gap-3 border-t border-line py-2.5 first:border-t-0 first:pt-1.5"
                >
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
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
