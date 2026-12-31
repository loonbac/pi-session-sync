"use client";

import { useState } from "react";
import { authHeaders } from "../lib/auth-headers";

/**
 * Inicio: home screen of the PWA. Hosts the free (workspace-less) agent
 * entry point and the notifications feed. The free-agent session never
 * appears in the rail workspace panel; it is reachable only from here.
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
  const [starting, setStarting] = useState(false);

  const startHomeAgent = async () => {
    if (starting) return;
    setStarting(true);
    try {
      const response = await fetch("./home-agent/start", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(token) }
      });
      if (!response.ok) throw new Error(`home-agent ${response.status}`);
      const data = (await response.json()) as { sessionId?: unknown };
      if (typeof data.sessionId !== "string" || data.sessionId.length === 0) {
        throw new Error("home-agent sin sesión");
      }
      onOpenSession(data.sessionId);
    } catch {
      onNotice("no se pudo iniciar el agente de Inicio");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto flex w-full max-w-[48rem] flex-col gap-4">
        <header>
          <h1 className="text-[20px] font-semibold tracking-[-0.015em] text-ink">Inicio</h1>
          <p className="mt-1 text-[13.5px] leading-[1.5] text-ink-3">
            Tu agente libre y las notificaciones recientes, sin proyecto de por medio.
          </p>
        </header>
        <section
          aria-label="Agente libre"
          className="rounded-[12px] border border-line bg-surface p-4 shadow-card"
        >
          <h2 className="text-[15px] font-medium text-ink">Agente libre</h2>
          <p className="mt-1 text-[13.5px] leading-[1.5] text-ink-2">
            Un agente para preguntas sueltas y trabajo sin repositorio. No está en el panel
            lateral porque no pertenece a ningún workspace; su conversación sigue aquí aunque
            cambies de proyecto.
          </p>
          <button
            type="button"
            disabled={starting}
            onClick={() => void startHomeAgent()}
            className="btn-spring mt-3 inline-flex min-h-11 items-center justify-center rounded-control bg-accent px-4 text-[13.5px] font-medium text-white hover:brightness-105 active:brightness-95 disabled:opacity-50 sm:min-h-9"
          >
            {starting ? "Iniciando…" : homeAgent.live ? "Continuar conversación" : "Hablar con el agente"}
          </button>
        </section>
        <section
          aria-label="Notificaciones"
          className="rounded-[12px] border border-line bg-surface p-4 shadow-card"
        >
          <h2 className="text-[15px] font-medium text-ink">Notificaciones</h2>
          {notifications.length === 0 ? (
            <p className="mt-2 text-[13px] leading-[1.5] text-ink-3">
              Sin notificaciones recientes. Aquí verás preguntas pendientes, actualizaciones de
              plugins y avisos de la app.
            </p>
          ) : (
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
          )}
        </section>
      </div>
    </div>
  );
}
