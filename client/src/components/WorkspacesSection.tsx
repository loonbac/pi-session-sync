"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import HoldButton from "./atoms/HoldButton";
import InlineAlert from "./primitives/InlineAlert";
import TaskRows, { type TaskRow } from "./primitives/TaskRows";
import { authHeaders } from "../lib/auth-headers";
import { pushToast } from "../lib/toast";
import {
  describeCallFailure,
  formatWorkspaceSessionDate,
  isSessionAlreadyOpen,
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
const HOLD_DELAY_MS = 700;
const HOLD_MS = 2500;
const RESET_AFTER_MS = 1400;
const HOLD_LABEL = "Mantén presionado…";
const SUCCESS_LABEL = "Eliminado";

export default function WorkspacesSection({
  token,
  refreshKey,
  onStarted,
  onChanged,
  onWorkspacesChange,
  rowsByWorkspace,
  openSessionIds = [],
  selectedId = null,
  onSelectSession,
  onCloseSession,
  query = "",
  pluginsUpdating = false
}: {
  token: string;
  refreshKey: number;
  onStarted: (sessionId: string, workspace?: Workspace, displayName?: string) => void;
  onChanged?: () => void;
  onWorkspacesChange?: (workspaces: Workspace[]) => void;
  rowsByWorkspace?: Record<string, TaskRow[]>;
  openSessionIds?: readonly string[];
  selectedId?: string | null;
  onSelectSession?: (sessionId: string) => void;
  onCloseSession?: (sessionId: string) => void;
  query?: string;
  pluginsUpdating?: boolean;
}) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loaded, setLoaded] = useState(false);
  const onWorkspacesChangeRef = useRef(onWorkspacesChange);
  onWorkspacesChangeRef.current = onWorkspacesChange;

  useEffect(() => {
    onWorkspacesChangeRef.current?.(workspaces);
  }, [workspaces]);
  const [error, setError] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [resumeFor, setResumeFor] = useState<string | null>(null);
  const [resumeSessions, setResumeSessions] = useState<WorkspaceSession[]>([]);
  const [resumeLoading, setResumeLoading] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const [startingSessionId, setStartingSessionId] = useState<string | null>(null);
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const [resetKeys, setResetKeys] = useState<Record<string, number>>({});
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragFixed, setDragFixed] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const cardRefs = useRef(new Map<string, HTMLLIElement>());
  const dragRef = useRef<{ id: string; grabOffsetY: number } | null>(null);
  const flipPrevRef = useRef<Map<string, number>>(new Map());

  // FLIP: sibling cards slide into their new slots instead of jumping when
  // the live order changes during a drag. Previous tops are captured in the
  // pointermove handler right before setDragOrder; here we invert and play.
  useLayoutEffect(() => {
    if (!draggingId || flipPrevRef.current.size === 0) return;
    const prevTops = flipPrevRef.current;
    flipPrevRef.current = new Map();
    for (const [id, prevTop] of prevTops) {
      if (id === draggingId) continue;
      const element = cardRefs.current.get(id);
      if (!element) continue;
      const dy = prevTop - element.getBoundingClientRect().top;
      if (dy === 0) continue;
      element.style.transition = "none";
      element.style.transform = `translateY(${dy}px)`;
      void element.offsetHeight;
      element.style.transition = "transform 200ms cubic-bezier(0.23, 1, 0.32, 1)";
      element.style.transform = "";
      window.setTimeout(() => {
        element.style.transition = "";
      }, 220);
    }
  }, [dragOrder, draggingId]);
  const dragOrderRef = useRef<string[] | null>(null);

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

  const startSession = async (workspace: Workspace, resumeSessionId?: string) => {
    if (pluginsUpdating) return;
    const workspaceId = workspace.id;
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
        pushToast(await readCallFailure(response, "no se pudo iniciar la sesión"), "error");
        return;
      }
      const result = (await response.json().catch(() => null)) as Partial<StartSessionResult> | null;
      if (!result || typeof result.sessionId !== "string" || result.sessionId === "") {
        pushToast(describeCallFailure(500, "respuesta inesperada al iniciar la sesión"), "error");
        return;
      }
      const displayName = resumeSessionId
        ? resumeSessions.find((session) => session.sessionId === resumeSessionId)?.name
        : undefined;
      setResumeFor(null);
      setResumeSessions([]);
      onStarted(result.sessionId, workspace, displayName);
      onChanged?.();
    } catch {
      pushToast("sin conexión — no se pudo iniciar la sesión", "error");
    } finally {
      setBusyKey("");
      setStartingSessionId(null);
    }
  };

  const confirmDelete = async (workspace: Workspace) => {
    setBusyKey(`delete:${workspace.id}`);
    setError("");
    try {
      const response = await fetch(`./workspaces/${encodeURIComponent(workspace.id)}`, {
        method: "DELETE",
        headers: authHeaders(tokenRef.current)
      });
      if (!response.ok && response.status !== 204) {
        pushToast(await readCallFailure(response, "no se pudo eliminar el workspace"), "error");
        setResetKeys((current) => ({ ...current, [workspace.id]: (current[workspace.id] ?? 0) + 1 }));
        return;
      }
      window.setTimeout(() => {
        setLeavingId(workspace.id);
        window.setTimeout(() => {
          setWorkspaces((current) => current.filter((item) => item.id !== workspace.id));
          setLeavingId(null);
          onChanged?.();
        }, 220);
      }, RESET_AFTER_MS);
    } catch {
      pushToast("sin conexión — no se pudo eliminar el workspace", "error");
      setResetKeys((current) => ({ ...current, [workspace.id]: (current[workspace.id] ?? 0) + 1 }));
    } finally {
      setBusyKey("");
    }
  };

  const normalizedQuery = query.trim().toLowerCase();
  const visibleWorkspaces = normalizedQuery
    ? workspaces.filter((workspace) => {
        const nameMatch = `${workspace.name} ${workspace.path}`.toLowerCase().includes(normalizedQuery);
        return nameMatch || (rowsByWorkspace?.[workspace.id]?.length ?? 0) > 0;
      })
    : workspaces;
  const displayedWorkspaces = dragOrder
    ? [...visibleWorkspaces].sort((a, b) => {
        const rank = (id: string) => {
          const index = dragOrder.indexOf(id);
          return index < 0 ? Number.MAX_SAFE_INTEGER : index;
        };
        return rank(a.id) - rank(b.id);
      })
    : visibleWorkspaces;

  const gripPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, workspaceId: string) => {
    if (query.trim() !== "") return;
    const rect = cardRefs.current.get(workspaceId)?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    dragRef.current = { id: workspaceId, grabOffsetY: event.clientY - rect.top };
    setDraggingId(workspaceId);
    setDragFixed({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });
    const initialOrder = visibleWorkspaces.map((workspace) => workspace.id);
    dragOrderRef.current = initialOrder;
    setDragOrder(initialOrder);

    // Window listeners (not pointer capture on the grip): live reorder moves
    // the dragged card in the DOM, which would drop capture and freeze it.
    const onMove = (moveEvent: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      setDragFixed((prev) => (prev ? { ...prev, top: moveEvent.clientY - drag.grabOffsetY } : prev));
      const current = dragOrderRef.current;
      if (!current) return;
      const others = current.filter((id) => id !== drag.id);
      let targetOthers = others.length;
      for (let index = 0; index < others.length; index++) {
        const otherRect = cardRefs.current.get(others[index]!)?.getBoundingClientRect();
        if (otherRect && moveEvent.clientY < otherRect.top + otherRect.height / 2) {
          targetOthers = index;
          break;
        }
      }
      const next = [...others.slice(0, targetOthers), drag.id, ...others.slice(targetOthers)];
      if (!next.every((id, index) => id === current[index])) {
        const prevTops = new Map<string, number>();
        for (const id of others) {
          const element = cardRefs.current.get(id);
          if (element) prevTops.set(id, element.getBoundingClientRect().top);
        }
        flipPrevRef.current = prevTops;
        dragOrderRef.current = next;
        setDragOrder(next);
      }
    };

    const onEnd = async () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      const drag = dragRef.current;
      dragRef.current = null;
      const finalOrder = dragOrderRef.current;
      dragOrderRef.current = null;
      setDraggingId(null);
      setDragFixed(null);
      if (!drag || !finalOrder) {
        setDragOrder(null);
        return;
      }
      const original = visibleWorkspaces.map((workspace) => workspace.id);
      if (finalOrder.every((id, index) => id === original[index])) {
        setDragOrder(null);
        return;
      }
      // Optimistic: apply the new order locally in the same tick as the drop
      // (batched with clearing dragOrder, so the list never flashes back to
      // the old order) and persist in the background.
      setWorkspaces((current) => {
        const byId = new Map(current.map((workspace) => [workspace.id, workspace]));
        const front = finalOrder
          .map((id) => byId.get(id))
          .filter((workspace): workspace is Workspace => workspace !== undefined);
        const rest = current.filter((workspace) => !finalOrder.includes(workspace.id));
        return [...front, ...rest];
      });
      setDragOrder(null);
      try {
        const response = await fetch("./workspaces/reorder", {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders(tokenRef.current) },
          body: JSON.stringify({ ids: finalOrder })
        });
        if (!response.ok) throw new Error(`http ${response.status}`);
        onChanged?.();
      } catch {
        pushToast("No se pudo guardar el nuevo orden de workspaces", "error");
        await loadWorkspaces();
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  if (!loaded && workspaces.length === 0) {
    return (
      <section aria-label="Workspaces" className="roam-section mt-3 px-2.5 pb-2">
        <h2 className="roam-section-title">Workspaces</h2>
        <div role="status" aria-label="Cargando workspaces" className="flex flex-col gap-1 pt-1">
          {[0, 1, 2].map((row) => (
            <div key={row} className="rounded-[10px] border border-line bg-surface" aria-hidden="true">
              <div className="flex items-center gap-1 pr-1">
                <span className="flex size-11 shrink-0 items-center justify-center">
                  <span className="relative h-3.5 w-2.5">
                    <span className="anim-skeleton absolute inset-0 rounded-[2px]" />
                  </span>
                </span>
                <span className="relative size-5 shrink-0">
                  <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
                </span>
                <div className={`relative mx-1.5 min-w-0 flex-1 ${row === 1 ? "max-w-[96px]" : "max-w-[125px]"}`}>
                  <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
                  <p className="invisible relative truncate text-[14px] font-medium leading-snug">workspace</p>
                </div>
                <span className="flex size-11 shrink-0 items-center justify-center">
                  <span className="relative size-5">
                    <span className="anim-skeleton absolute inset-0 rounded-control" />
                  </span>
                </span>
                <span className="flex size-11 shrink-0 items-center justify-center">
                  <span className="relative size-5">
                    <span className="anim-skeleton absolute inset-0 rounded-control" />
                  </span>
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (visibleWorkspaces.length === 0) {
    return error !== "" ? (
      <section aria-label="Workspaces" className="roam-section mt-3 px-2.5 pb-2">
        <h2 className="roam-section-title">Workspaces</h2>
        <InlineAlert role="alert" message={error} onDismiss={() => setError("")} className="mt-1" />
      </section>
    ) : null;
  }

  return (
    <section aria-label="Workspaces" className="roam-section mt-3 px-2.5 pb-2">
      <h2 className="roam-section-title">Workspaces</h2>
      {error !== "" && (
        <InlineAlert role="alert" message={error} onDismiss={() => setError("")} className="mb-1.5" />
      )}
      <ul className="flex flex-col gap-1">
        {displayedWorkspaces.map((workspace) => {
          const resumeOpen = resumeFor === workspace.id;
          const newBusy = busyKey === `new:${workspace.id}`;
          const rows = rowsByWorkspace?.[workspace.id] ?? [];
          const isDragged = draggingId === workspace.id;
          const card = (
            <li
              ref={(element) => {
                if (element) cardRefs.current.set(workspace.id, element);
                else cardRefs.current.delete(workspace.id);
              }}
              className={`workspace-row rounded-[10px] border border-line bg-surface ${
                leavingId === workspace.id ? "workspace-leaving" : ""
              }${isDragged ? " shadow-raised" : ""}`}
              style={
                isDragged && dragFixed
                  ? {
                      position: "fixed",
                      top: dragFixed.top,
                      left: dragFixed.left,
                      width: dragFixed.width,
                      zIndex: 30,
                      transform: "scale(1.02)",
                    }
                  : undefined
              }
            >
              <div className="flex items-center gap-1 pr-1">
                <button
                  type="button"
                  aria-label={`Reordenar workspace ${workspace.name}`}
                  title="Arrastrar para reordenar"
                  disabled={query.trim() !== ""}
                  onPointerDown={(event) => gripPointerDown(event, workspace.id)}

                  className="btn-spring flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-[8px] text-ink-3 hover:bg-hover hover:text-ink active:cursor-grabbing disabled:opacity-40"
                >
                  <svg width="10" height="15" viewBox="0 0 10 15" fill="currentColor" aria-hidden="true">
                    <circle cx="2.5" cy="2.5" r="1.2" />
                    <circle cx="7.5" cy="2.5" r="1.2" />
                    <circle cx="2.5" cy="7.5" r="1.2" />
                    <circle cx="7.5" cy="7.5" r="1.2" />
                    <circle cx="2.5" cy="12.5" r="1.2" />
                    <circle cx="7.5" cy="12.5" r="1.2" />
                  </svg>
                </button>
                <div className="flex min-w-0 flex-1 justify-center">
                <HoldButton
                  className="w-full max-w-56"
                  leading={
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
                  }
                  key={`hold:${workspace.id}:${resetKeys[workspace.id] ?? 0}`}
                  holdDelay={HOLD_DELAY_MS}
                  duration={HOLD_MS}
                  resetAfter={RESET_AFTER_MS}
                  label={workspace.name}
                  holdingLabel={HOLD_LABEL}
                  successLabel={SUCCESS_LABEL}
                  title={workspace.path}
                  aria-label={`Workspace ${workspace.name}`}
                  onConfirm={() => void confirmDelete(workspace)}
                />
                </div>
                <span className="workspace-actions flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void startSession(workspace)}
                  disabled={busyKey !== "" || pluginsUpdating}
                  aria-label={`Nueva sesión en ${workspace.name}`}
                  title={pluginsUpdating ? "Actualizando plugins…" : "Nueva sesión"}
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
                    className={newBusy ? "anim-plus-starting" : undefined}
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    resumeOpen ? setResumeFor(null) : void loadResumeSessions(workspace.id)
                  }
                  disabled={busyKey !== "" || pluginsUpdating}
                  aria-expanded={resumeOpen}
                  aria-label={`Reanudar sesión en ${workspace.name}`}
                  title={pluginsUpdating ? "Actualizando plugins…" : "Reanudar sesión"}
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
                </span>
              </div>
              {rows.length > 0 && (
                <div className="workspace-sessions border-t border-line">
                  <TaskRows
                    rows={rows}
                    selectedKey={selectedId}
                    onToggleRow={(key) => onSelectSession?.(key)}
                    onCloseRow={onCloseSession}
                  />
                </div>
              )}
              {resumeOpen && (
                <div className="anim-panel-enter mx-2 border-t border-line pb-2 pt-1.5">
                  {resumeError !== "" && (
                    <InlineAlert role="alert" message={resumeError} onDismiss={() => setResumeError("")} className="mb-1.5" />
                  )}
                  {resumeLoading && (
                    <div role="status" aria-label="Cargando sesiones previas" className="anim-panel-enter flex flex-col gap-1 py-1">
                      {[0, 1].map((row) => (
                        <div key={row} className="flex min-h-11 flex-col justify-center gap-1 rounded-control px-2 py-1.5" aria-hidden="true">
                          <div className="flex w-full items-baseline gap-2">
                            <span className={`relative min-w-0 flex-1 ${row === 0 ? "max-w-[140px]" : "max-w-[115px]"}`}>
                              <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
                              <span className="invisible relative block truncate text-[13px] font-medium leading-snug">sesión previa</span>
                            </span>
                            <span className="relative ml-auto shrink-0">
                              <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
                              <span className="invisible relative text-[11px] leading-snug">30 dic</span>
                            </span>
                          </div>
                          <span className="relative w-4/5">
                            <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
                            <span className="invisible relative block truncate text-[12px] leading-[1.4]">Extracto de la sesión previa</span>
                          </span>
                        </div>
                      ))}
                    </div>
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
                        const alreadyOpen = isSessionAlreadyOpen(session.sessionId, openSessionIds);
                        return (
                          <li key={session.sessionId}>
                            <button
                              type="button"
                              onClick={() => {
                                if (!alreadyOpen) void startSession(workspace, session.sessionId);
                              }}
                              disabled={busyKey !== "" || pluginsUpdating || alreadyOpen}
                              className="btn-row-spring flex min-h-11 w-full flex-col items-start gap-0.5 rounded-control px-2 py-1.5 text-left hover:bg-hover disabled:opacity-50"
                            >
                              <span className="flex w-full items-baseline gap-2">
                                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                                  {session.name}
                                </span>
                                {alreadyOpen && (
                                  <span className="shrink-0 rounded-full bg-field px-1.5 py-0.5 text-[10px] font-medium text-ink-3">
                                    Abierta
                                  </span>
                                )}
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
          return (
            <Fragment key={workspace.id}>
              {isDragged && dragFixed && (
                <li aria-hidden="true" style={{ height: dragFixed.height }} className="rounded-[10px] border border-dashed border-line bg-surface/50" />
              )}
              {/* Portal to body while dragging: a fixed card nested in the rail
                  scroll/section ancestors can inherit an unexpected containing
                  block (transform/filter from entrance animations) and land
                  offset from the pointer. At body level, fixed means viewport. */}
              {isDragged && dragFixed ? createPortal(card, document.body) : card}
            </Fragment>
          );
        })}
      </ul>
    </section>
  );
}
