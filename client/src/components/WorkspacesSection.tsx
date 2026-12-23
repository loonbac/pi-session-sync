"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { authHeaders } from "../lib/auth-headers";
import {
  describeCallFailure,
  formatWorkspaceSessionDate,
  normalizeWorkspaceSessions,
  normalizeWorkspaces,
  readCallFailure,
  type StartSessionResult,
  type Workspace,
  type WorkspaceSession
} from "../lib/workspaces";

/**
 * Sección «Workspaces» del rail (S3/S4 de odd/tasks/pi-session-manager.md):
 * lista los workspaces del daemon, arranca sesión nueva con «Nueva sesión»
 * y ofrece «Reanudar» con las sesiones previas del workspace.
 */
const LONG_PRESS_MS = 600;

export default function WorkspacesSection({
  token,
  refreshKey,
  onStarted,
  onChanged
}: {
  token: string;
  refreshKey: number;
  onStarted: (sessionId: string) => void;
  onChanged?: () => void;
}) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [resumeFor, setResumeFor] = useState<string | null>(null);
  const [resumeSessions, setResumeSessions] = useState<WorkspaceSession[]>([]);
  const [resumeLoading, setResumeLoading] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const [startingSessionId, setStartingSessionId] = useState<string | null>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  const pressTimer = useRef<number | null>(null);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);

  const tokenRef = useRef(token);
  tokenRef.current = token;

  const loadWorkspaces = useCallback(async () => {
    try {
      const response = await fetch("./workspaces", {
        headers: authHeaders(tokenRef.current),
        cache: "no-store"
      });
      if (!response.ok) {
        setError(await readCallFailure(response, "no se pudieron cargar los workspaces"));
        return;
      }
      const body = (await response.json()) as { workspaces?: unknown };
      setWorkspaces(normalizeWorkspaces(body?.workspaces));
      setError("");
    } catch {
      setError("sin conexión — no se pudieron cargar los workspaces");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces, refreshKey]);

  const loadResumeSessions = useCallback(async (workspaceId: string) => {
    setResumeFor(workspaceId);
    setResumeSessions([]);
    setResumeError("");
    setResumeLoading(true);
    try {
      const response = await fetch(`./workspaces/${encodeURIComponent(workspaceId)}/sessions`, {
        headers: authHeaders(tokenRef.current),
        cache: "no-store"
      });
      if (!response.ok) {
        setResumeError(await readCallFailure(response, "no se pudieron cargar las sesiones previas"));
        return;
      }
      const body = (await response.json()) as { sessions?: unknown };
      setResumeSessions(normalizeWorkspaceSessions(body?.sessions));
    } catch {
      setResumeError("sin conexión — no se pudieron cargar las sesiones previas");
    } finally {
      setResumeLoading(false);
    }
  }, []);

  const startSession = async (workspaceId: string, resumeSessionId?: string) => {
    setBusyKey(resumeSessionId ? `resume:${resumeSessionId}` : `new:${workspaceId}`);
    setStartingSessionId(resumeSessionId ?? null);
    setError("");
    try {
      const payload: { workspaceId: string; resumeSessionId?: string } = { workspaceId };
      if (resumeSessionId) payload.resumeSessionId = resumeSessionId;
      const response = await fetch("./sessions/start", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(tokenRef.current) },
        body: JSON.stringify(payload)
      });
      if (!response.ok) {
        setError(await readCallFailure(response, "no se pudo iniciar la sesión"));
        return;
      }
      const result = (await response.json().catch(() => null)) as Partial<StartSessionResult> | null;
      if (!result || typeof result.sessionId !== "string" || result.sessionId === "") {
        setError(describeCallFailure(500, "respuesta inesperada al iniciar la sesión"));
        return;
      }
      setResumeFor(null);
      setResumeSessions([]);
      onStarted(result.sessionId);
      onChanged?.();
    } catch {
      setError("sin conexión — no se pudo iniciar la sesión");
    } finally {
      setBusyKey("");
      setStartingSessionId(null);
    }
  };

  const clearPress = useCallback(() => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    pressOrigin.current = null;
  }, []);

  const beginPress = (workspaceId: string) => (event: ReactPointerEvent<HTMLLIElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    clearPress();
    pressOrigin.current = { x: event.clientX, y: event.clientY };
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      setResumeFor(null);
      setArmedId(workspaceId);
    }, LONG_PRESS_MS);
  };

  const movePress = (event: ReactPointerEvent<HTMLLIElement>) => {
    const origin = pressOrigin.current;
    if (!origin) return;
    if (Math.abs(event.clientX - origin.x) > 10 || Math.abs(event.clientY - origin.y) > 10) {
      clearPress();
    }
  };

  const deleteWorkspace = async (workspace: Workspace) => {
    setBusyKey(`delete:${workspace.id}`);
    setError("");
    try {
      const response = await fetch(`./workspaces/${encodeURIComponent(workspace.id)}`, {
        method: "DELETE",
        headers: authHeaders(tokenRef.current)
      });
      if (!response.ok && response.status !== 204) {
        setError(await readCallFailure(response, "no se pudo eliminar el workspace"));
        return;
      }
      setArmedId(null);
      setWorkspaces((current) => current.filter((item) => item.id !== workspace.id));
      onChanged?.();
    } catch {
      setError("sin conexión — no se pudo eliminar el workspace");
    } finally {
      setBusyKey("");
    }
  };

  useEffect(() => {
    if (armedId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setArmedId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [armedId]);

  if (!loaded && workspaces.length === 0) {
    return (
      <section aria-label="Workspaces" className="roam-section px-3.5 pb-2">
        <h2 className="roam-section-title px-0">Workspaces</h2>
        <p className="px-0 py-1 text-[13px] text-ink-3">Cargando workspaces…</p>
      </section>
    );
  }

  if (workspaces.length === 0) {
    return error !== "" ? (
      <section aria-label="Workspaces" className="roam-section px-3.5 pb-2">
        <h2 className="roam-section-title px-0">Workspaces</h2>
        <p role="alert" className="px-0 py-1 text-[13px] leading-[1.45] text-red">
          {error}
        </p>
      </section>
    ) : null;
  }

  return (
    <section aria-label="Workspaces" className="roam-section px-2.5 pb-2">
      <h2 className="roam-section-title px-1">Workspaces</h2>
      {error !== "" && (
        <p role="alert" className="px-1 py-1 text-[13px] leading-[1.45] text-red">
          {error}
        </p>
      )}
      <ul className="flex flex-col gap-1">
        {workspaces.map((workspace) => {
          const resumeOpen = resumeFor === workspace.id;
          const newBusy = busyKey === `new:${workspace.id}`;
          const armed = armedId === workspace.id;
          const deleteBusy = busyKey === `delete:${workspace.id}`;
          return (
            <li
              key={workspace.id}
              onPointerDown={beginPress(workspace.id)}
              onPointerMove={movePress}
              onPointerUp={clearPress}
              onPointerLeave={clearPress}
              onPointerCancel={clearPress}
              className={`rounded-[10px] border border-line bg-surface ${
                armed ? "workspace-armed border-red" : ""
              }`}
            >
              <div className="flex items-center gap-1 pl-2 pr-1">
                <span className="roam-lead shrink-0" aria-hidden="true">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                  </svg>
                </span>
                <span
                  className="min-w-0 flex-1 truncate text-[14px] text-ink"
                  title={workspace.path}
                >
                  {workspace.name}
                </span>
                {armed ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void deleteWorkspace(workspace)}
                      disabled={busyKey !== ""}
                      aria-label={`Eliminar workspace ${workspace.name}`}
                      title="Eliminar workspace"
                      className="btn-spring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control bg-red text-white hover:brightness-105 disabled:opacity-40"
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13" />
                        <path d="M10 11v6M14 11v6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => setArmedId(null)}
                      disabled={deleteBusy}
                      aria-label={`Cancelar eliminación de ${workspace.name}`}
                      title="Cancelar"
                      className="btn-spring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40"
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M6 6l12 12M18 6L6 18" />
                      </svg>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void startSession(workspace.id)}
                      disabled={busyKey !== ""}
                      aria-label={`Nueva sesión en ${workspace.name}`}
                      title="Nueva sesión"
                      className="btn-spring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40"
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        resumeOpen ? setResumeFor(null) : void loadResumeSessions(workspace.id)
                      }
                      disabled={busyKey !== ""}
                      aria-expanded={resumeOpen}
                      aria-label={`Reanudar sesión en ${workspace.name}`}
                      title="Reanudar sesión"
                      className="btn-spring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40"
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 12a9 9 0 1 0 2.64-6.36M3 3v6h6" />
                        <path d="M12 8v4l3 2" />
                      </svg>
                    </button>
                  </>
                )}
              </div>
              {newBusy && (
                <p className="px-3 pb-1 text-[12px] text-ink-3">Iniciando sesión…</p>
              )}
              {resumeOpen && (
                <div className="mx-2 border-t border-line pb-2 pt-1.5">
                  {resumeError !== "" && (
                    <p role="alert" className="py-1 text-[13px] leading-[1.45] text-red">
                      {resumeError}
                    </p>
                  )}
                  {resumeLoading && (
                    <p className="py-1 text-[13px] text-ink-3">Cargando sesiones previas…</p>
                  )}
                  {!resumeLoading && resumeError === "" && resumeSessions.length === 0 && (
                    <p className="py-1 text-[13px] text-ink-3">
                      Sin sesiones previas en este workspace.
                    </p>
                  )}
                  {resumeSessions.length > 0 && (
                    <ul className="flex flex-col gap-1">
                      {resumeSessions.map((session) => {
                        const busy = startingSessionId === session.sessionId;
                        return (
                          <li key={session.sessionId}>
                            <button
                              type="button"
                              onClick={() => void startSession(workspace.id, session.sessionId)}
                              disabled={busyKey !== ""}
                              className="btn-row-spring flex min-h-11 w-full flex-col items-start gap-0.5 rounded-control px-2 py-1.5 text-left hover:bg-hover disabled:opacity-50"
                            >
                              <span className="flex w-full items-baseline gap-2">
                                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                  {session.name}
                                </span>
                                <span className="shrink-0 text-[11px] text-ink-3">
                                  {formatWorkspaceSessionDate(session.updatedAt)}
                                </span>
                              </span>
                              {session.preview !== "" && (
                                <span className="line-clamp-2 w-full text-[12px] leading-[1.4] text-ink-2">
                                  {session.preview}
                                </span>
                              )}
                              {busy && (
                                <span className="text-[11px] text-ink-3">Reanudando…</span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
