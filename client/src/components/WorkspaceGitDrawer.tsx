"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import GitGraphView from "./GitGraphView";
import InlineAlert from "./primitives/InlineAlert";
import { authHeaders } from "../lib/auth-headers";
import { useScrollLock } from "../lib/use-scroll-lock";
import { useExitAnimation } from "../lib/use-exit-animation";
import { readCallFailure, type Workspace } from "../lib/workspaces";
import {
  filterGitBranches,
  formatGitOperation,
  formatGitRelativeTime,
  normalizeWorkspaceGitSnapshot,
  splitGitPath,
  totalWorkingTreeChanges,
  type GitChangeCode,
  type GitFileChange,
  type WorkspaceGitSnapshot
} from "../lib/workspace-git";

type GitDrawerState =
  | { kind: "loading" }
  | { kind: "ready"; data: WorkspaceGitSnapshot; refreshing: boolean; refreshError: string | null }
  | { kind: "error"; message: string };

type GitDrawerTab = "graph" | "branches" | "changes" | "repo";

const CHANGE_BADGE_TONE: Record<GitChangeCode, string> = {
  A: "bg-green-tint text-green",
  M: "bg-orange-tint text-orange",
  D: "bg-red-tint text-red",
  R: "bg-accent-tint text-accent-ink",
  C: "bg-accent-tint text-accent-ink",
  T: "bg-orange-tint text-orange",
  U: "bg-red-tint text-red",
  "?": "bg-field text-ink-3"
};

function formatClockTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  try {
    return new Intl.DateTimeFormat("es", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    }).format(new Date(timestampMs));
  } catch {
    return "";
  }
}

/**
 * Drawer deslizante desde la derecha con el estado completo de Git de un
 * workspace: rama actual, estado del árbol de trabajo, ramas locales/remotas,
 * commits recientes, worktrees, stashes, tags y remotos.
 */
export default function WorkspaceGitDrawer({
  workspace,
  token,
  onClose
}: {
  workspace: Workspace;
  token: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<GitDrawerState>({ kind: "loading" });
  const [tab, setTab] = useState<GitDrawerTab>("graph");
  const [branchQuery, setBranchQuery] = useState("");
  const [remotesExpanded, setRemotesExpanded] = useState(false);

  const tokenRef = useRef(token);
  tokenRef.current = token;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const panelRef = useRef<HTMLElement | null>(null);
  const requestIdRef = useRef(0);

  useScrollLock(true);
  const { closing, requestClose } = useExitAnimation(onClose);

  const fetchSnapshot = useCallback(async (mode: "initial" | "refresh") => {
    const reqId = ++requestIdRef.current;
    const currentWs = workspaceRef.current;
    if (mode === "initial") {
      setState({ kind: "loading" });
    } else {
      setState((prev) =>
        prev.kind === "ready" ? { ...prev, refreshing: true, refreshError: null } : { kind: "loading" }
      );
    }

    try {
      const response = await fetch(`./workspaces/${encodeURIComponent(currentWs.id)}/git`, {
        headers: authHeaders(tokenRef.current),
        cache: "no-store"
      });
      if (reqId !== requestIdRef.current) return;
      if (!response.ok) {
        const message = await readCallFailure(response, "no se pudo leer el estado de git");
        setState((prev) =>
          mode === "refresh" && prev.kind === "ready"
            ? { ...prev, refreshing: false, refreshError: message }
            : { kind: "error", message }
        );
        return;
      }
      const raw: unknown = await response.json();
      if (reqId !== requestIdRef.current) return;
      const snapshot = normalizeWorkspaceGitSnapshot(raw, {
        id: currentWs.id,
        name: currentWs.name,
        path: currentWs.path
      });
      setState({ kind: "ready", data: snapshot, refreshing: false, refreshError: null });
    } catch {
      if (reqId !== requestIdRef.current) return;
      const message = "sin conexión — no se pudo consultar el repositorio git";
      setState((prev) =>
        mode === "refresh" && prev.kind === "ready"
          ? { ...prev, refreshing: false, refreshError: message }
          : { kind: "error", message }
      );
    }
  }, []);

  useEffect(() => {
    setTab("graph");
    setBranchQuery("");
    setRemotesExpanded(false);
    void fetchSnapshot("initial");
  }, [workspace.id, fetchSnapshot]);

  useEffect(() => {
    panelRef.current?.focus();
  }, [workspace.id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestClose]);

  const snapshot = state.kind === "ready" ? state.data : null;
  const filteredLocal = useMemo(
    () => (snapshot ? filterGitBranches(snapshot.branches, branchQuery) : []),
    [snapshot, branchQuery]
  );
  const filteredRemote = useMemo(
    () => (snapshot ? filterGitBranches(snapshot.remoteBranches, branchQuery) : []),
    [snapshot, branchQuery]
  );

  const changeCount = snapshot ? totalWorkingTreeChanges(snapshot.workingTree) : 0;
  const repoExtraCount = snapshot
    ? snapshot.worktrees.length + snapshot.stashes.length + snapshot.tags.length + snapshot.remotes.length
    : 0;
  const operationLabel = snapshot ? formatGitOperation(snapshot.head.operation) : null;
  const isRefreshing = state.kind === "ready" && state.refreshing;

  const drawer = (
    <div className="fixed inset-0 z-50 flex justify-end" role="presentation">
      <div
        aria-hidden="true"
        onClick={requestClose}
        className={`${closing ? "anim-backdrop-out" : "anim-backdrop-fade"} absolute inset-0 bg-black/30 dark:bg-black/50`}
      />
      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="git-drawer-title"
        className={`${closing ? "anim-drawer-out" : "anim-drawer-in"} relative z-10 flex h-dvh w-full max-w-[580px] flex-col border-l border-line bg-canvas text-ink shadow-overlay outline-none`}
      >
        {/* Header */}
        <header className="shrink-0 border-b border-line px-4 pb-3 pt-3.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="shrink-0 text-ink-2"
                >
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path d="M18 9a9 9 0 0 1-9 9" />
                </svg>
                <h2
                  id="git-drawer-title"
                  className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink"
                >
                  {workspace.name}
                </h2>
              </div>
              <p
                title={workspace.path}
                className="mt-0.5 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[11.5px] text-ink-3"
              >
                {workspace.path}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void fetchSnapshot("refresh")}
                disabled={state.kind === "loading" || isRefreshing}
                aria-label="Actualizar estado de git"
                title="Actualizar"
                className="btn-spring inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40 sm:min-h-8 sm:min-w-8"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className={isRefreshing ? "animate-spin" : undefined}
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
              </button>
              <button
                type="button"
                onClick={requestClose}
                aria-label="Cerrar panel de git"
                title="Cerrar (Esc)"
                className="btn-spring inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink sm:min-h-8 sm:min-w-8"
              >
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* HEAD telemetry summary bar (real or mirrored skeleton while loading) */}
          {snapshot ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-surface px-3 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="inline-flex max-w-full items-center gap-1.5 rounded-[4px] bg-accent-tint px-2 py-0.5 font-mono text-[12.5px] font-medium text-accent-ink">
                  <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  <span className="truncate">
                    {snapshot.head.unborn
                      ? snapshot.head.branch ?? "sin commits"
                      : snapshot.head.detached
                        ? "HEAD desacoplado"
                        : snapshot.head.branch ?? "HEAD"}
                  </span>
                </span>
                {snapshot.head.oid && (
                  <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                    {snapshot.head.oid}
                  </span>
                )}
                {snapshot.head.upstream ? (
                  <span className="inline-flex items-center gap-1 font-mono text-[11.5px] tabular-nums text-ink-3">
                    <span>→ {snapshot.head.upstream}</span>
                    {snapshot.head.ahead > 0 && (
                      <span className="text-green">↑{snapshot.head.ahead}</span>
                    )}
                    {snapshot.head.behind > 0 && (
                      <span className="text-orange">↓{snapshot.head.behind}</span>
                    )}
                    {snapshot.head.ahead === 0 && snapshot.head.behind === 0 && (
                      <span className="text-green">al día</span>
                    )}
                  </span>
                ) : (
                  <span className="text-[11.5px] text-ink-3">solo local</span>
                )}
                {operationLabel && (
                  <span className="rounded-[4px] bg-orange-tint px-1.5 py-0.5 text-[11px] font-medium text-orange">
                    {operationLabel}
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => setTab("changes")}
                className={`shrink-0 rounded-[4px] px-2 py-0.5 text-[11.5px] font-medium tabular-nums transition-colors ${
                  snapshot.workingTree.counts.conflicted > 0
                    ? "bg-red-tint text-red"
                    : changeCount > 0
                      ? "bg-orange-tint text-orange"
                      : "bg-green-tint text-green"
                }`}
              >
                {snapshot.workingTree.counts.conflicted > 0
                  ? `${snapshot.workingTree.counts.conflicted} conflicto${snapshot.workingTree.counts.conflicted === 1 ? "" : "s"}`
                  : changeCount > 0
                    ? `${changeCount} cambio${changeCount === 1 ? "" : "s"}`
                    : "Árbol limpio"}
              </button>
            </div>
          ) : state.kind === "loading" ? (
            <div
              aria-hidden="true"
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-surface px-3 py-2"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="anim-skeleton inline-flex items-center rounded-[4px] px-2 py-0.5 font-mono text-[12.5px]">
                  <span className="invisible">main-branch</span>
                </span>
                <span className="anim-skeleton inline-block rounded-[3px] font-mono text-[11.5px]">
                  <span className="invisible">80f3439</span>
                </span>
                <span className="anim-skeleton inline-block rounded-[3px] font-mono text-[11.5px]">
                  <span className="invisible">→ origin/main</span>
                </span>
              </div>
              <span className="anim-skeleton inline-block shrink-0 rounded-[4px] px-2 py-0.5 text-[11.5px]">
                <span className="invisible">Árbol limpio</span>
              </span>
            </div>
          ) : null}
        </header>

        {/* Tabs (real or mirrored skeleton while loading to prevent layout jump) */}
        {snapshot ? (
          <nav
            role="tablist"
            aria-label="Secciones de git"
            className="flex shrink-0 items-center justify-between gap-0.5 overflow-x-auto border-b border-line bg-canvas px-3 sm:justify-start sm:gap-1 sm:px-4"
          >
            {(
              [
                { id: "graph", label: "Grafo", count: snapshot.recentCommits.length },
                { id: "branches", label: "Ramas", count: snapshot.branches.length },
                { id: "changes", label: "Cambios", count: changeCount },
                { id: "repo", label: "Repo", count: repoExtraCount }
              ] as const
            ).map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={`relative inline-flex min-h-11 shrink-0 items-center gap-1 px-1.5 text-[12.5px] font-medium transition-colors sm:min-h-10 sm:gap-1.5 sm:px-2.5 sm:text-[13px] ${
                    active ? "text-ink" : "text-ink-3 hover:text-ink"
                  }`}
                >
                  <span>{item.label}</span>
                  <span
                    className={`rounded-[3px] px-1 py-0.5 font-mono text-[10.5px] tabular-nums sm:px-1.5 sm:text-[11px] ${
                      item.id === "changes" && changeCount > 0
                        ? snapshot.workingTree.counts.conflicted > 0
                          ? "bg-red-tint text-red"
                          : "bg-orange-tint text-orange"
                        : active
                          ? "bg-field text-ink"
                          : "bg-surface text-ink-3"
                    }`}
                  >
                    {item.count}
                  </span>
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-1 bottom-0 h-[2px] rounded-full bg-accent sm:inset-x-2"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        ) : state.kind === "loading" ? (
          <div
            aria-hidden="true"
            className="flex shrink-0 items-center justify-between gap-0.5 overflow-x-auto border-b border-line bg-canvas px-3 sm:justify-start sm:gap-1 sm:px-4"
          >
            {(["Grafo", "Ramas", "Cambios", "Repo"] as const).map((label, index) => (
              <div
                key={label}
                className={`relative inline-flex min-h-11 shrink-0 items-center gap-1 px-1.5 text-[12.5px] font-medium sm:min-h-10 sm:gap-1.5 sm:px-2.5 sm:text-[13px] ${
                  index === 0 ? "text-ink-2" : "text-ink-4"
                }`}
              >
                <span>{label}</span>
                <span className="anim-skeleton rounded-[3px] px-1 py-0.5 font-mono text-[10.5px] sm:px-1.5 sm:text-[11px]">
                  <span className="invisible">12</span>
                </span>
                {index === 0 && (
                  <span className="absolute inset-x-1 bottom-0 h-[2px] rounded-full bg-line-strong/40 sm:inset-x-2" />
                )}
              </div>
            ))}
          </div>
        ) : null}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
          {(() => {
            switch (state.kind) {
              case "loading":
                return (
                  <div
                    role="status"
                    aria-label="Cargando estado de git"
                    className="flex flex-col gap-3"
                  >
                    {/* Mirrored graph filter input */}
                    <div
                      aria-hidden="true"
                      className="rounded-control border border-line bg-surface px-3 py-2"
                    >
                      <span className="anim-skeleton inline-block w-52 max-w-full rounded-[3px] text-[13px]">
                        <span className="invisible">Filtrar grafo por rama…</span>
                      </span>
                    </div>

                    {/* Mirrored GitGraphView card with 2-lane DAG rail and commit rows */}
                    <div
                      aria-hidden="true"
                      className="overflow-hidden rounded-control border border-line bg-canvas"
                    >
                      <ol className="flex flex-col divide-y divide-line/60">
                        {(
                          [
                            { width: "w-4/5", hasRef: true, lane: 0, isHead: true, forkOut: true, mergeIn: false, passLane1: false },
                            { width: "w-2/3", hasRef: true, lane: 1, isHead: false, forkOut: false, mergeIn: false, passLane1: false },
                            { width: "w-3/4", hasRef: false, lane: 1, isHead: false, forkOut: false, mergeIn: true, passLane1: false },
                            { width: "w-4/5", hasRef: true, lane: 0, isHead: false, forkOut: false, mergeIn: false, passLane1: false },
                            { width: "w-3/5", hasRef: false, lane: 0, isHead: false, forkOut: false, mergeIn: false, passLane1: false },
                            { width: "w-2/3", hasRef: false, lane: 0, isHead: false, forkOut: false, mergeIn: false, passLane1: false }
                          ] as const
                        ).map((row, index, list) => {
                          const cx = row.lane === 0 ? 12 : 28;
                          const isFirst = index === 0;
                          const isLast = index === list.length - 1;
                          return (
                            <li
                              key={index}
                              className={`flex items-stretch ${row.isHead ? "bg-surface/80" : ""}`}
                            >
                              <div className="relative w-11 shrink-0 self-stretch">
                                <svg
                                  width={44}
                                  className="pointer-events-none absolute inset-0 block h-full w-full overflow-visible"
                                >
                                  {/* Primary lane 0 line */}
                                  <line
                                    x1={12}
                                    y1={isFirst ? 20 : 0}
                                    x2={12}
                                    y2={isLast ? 20 : "100%"}
                                    stroke="var(--line)"
                                    strokeWidth="2"
                                  />
                                  {/* Fork from lane 0 to lane 1 */}
                                  {row.forkOut && (
                                    <>
                                      <path
                                        d="M 12 20 C 12 32, 28 32, 28 44"
                                        fill="none"
                                        stroke="var(--line)"
                                        strokeWidth="2"
                                      />
                                      <line x1={28} y1={44} x2={28} y2="100%" stroke="var(--line)" strokeWidth="2" />
                                    </>
                                  )}
                                  {/* Active lane 1 vertical segment */}
                                  {row.lane === 1 && (
                                    <line
                                      x1={28}
                                      y1="0"
                                      x2={28}
                                      y2={row.mergeIn ? 20 : "100%"}
                                      stroke="var(--line)"
                                      strokeWidth="2"
                                    />
                                  )}
                                  {/* Merge curve from lane 1 back to lane 0 */}
                                  {row.mergeIn && (
                                    <path
                                      d="M 28 20 C 28 32, 12 32, 12 44"
                                      fill="none"
                                      stroke="var(--line)"
                                      strokeWidth="2"
                                    />
                                  )}
                                  {/* Node dot */}
                                  {row.isHead ? (
                                    <g>
                                      <circle cx={cx} cy={20} r="6" fill="var(--canvas)" stroke="var(--faint)" strokeWidth="2.25" />
                                      <circle cx={cx} cy={20} r="2.75" fill="var(--faint)" />
                                    </g>
                                  ) : (
                                    <circle cx={cx} cy={20} r="4" fill="var(--faint)" stroke="var(--canvas)" strokeWidth="1.5" />
                                  )}
                                </svg>
                              </div>
                              <div className="min-w-0 flex-1 py-2 pr-3 pl-1">
                                {row.hasRef && (
                                  <div className="mb-1 flex items-center gap-1">
                                    <span className="anim-skeleton inline-block rounded-[3px] px-1.5 py-0.5 font-mono text-[10.5px] leading-tight">
                                      <span className="invisible">origin/main</span>
                                    </span>
                                    {row.isHead && (
                                      <span className="anim-skeleton inline-block rounded-[3px] px-1.5 py-0.5 font-mono text-[10.5px] leading-tight">
                                        <span className="invisible">feat/branch</span>
                                      </span>
                                    )}
                                  </div>
                                )}
                                <div className={`anim-skeleton ${row.width} rounded-[3px] text-[13px] leading-snug`}>
                                  <span className="invisible">Commit message placeholder</span>
                                </div>
                                <div className="mt-1 flex items-center gap-2 text-[11px]">
                                  <span className="anim-skeleton rounded-[3px] font-mono">
                                    <span className="invisible">97f5980</span>
                                  </span>
                                  <span className="anim-skeleton rounded-[3px]">
                                    <span className="invisible">Autor</span>
                                  </span>
                                  <span className="anim-skeleton ml-auto rounded-[3px]">
                                    <span className="invisible">hace 2 h</span>
                                  </span>
                                </div>
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  </div>
                );

              case "error":
                return (
                  <div className="flex flex-col gap-3 py-2">
                    <InlineAlert role="alert" message={state.message} />
                    <div>
                      <button
                        type="button"
                        onClick={() => void fetchSnapshot("initial")}
                        className="btn-spring inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[13px] font-medium text-ink hover:bg-hover sm:min-h-9"
                      >
                        Reintentar
                      </button>
                    </div>
                  </div>
                );

              case "ready":
                return (
                  <div className="flex flex-col gap-4">
                    {state.refreshError && (
                      <InlineAlert
                        role="alert"
                        message={state.refreshError}
                        onDismiss={() =>
                          setState((prev) =>
                            prev.kind === "ready" ? { ...prev, refreshError: null } : prev
                          )
                        }
                      />
                    )}
                    {(() => {
                      switch (tab) {
                        case "graph":
                          return (
                            <GitGraphView
                              commits={state.data.recentCommits}
                              headOid={state.data.head.oid}
                              remoteNames={state.data.remotes.map((remote) => remote.name)}
                            />
                          );

                        case "branches":
                          return (
                            <div role="tabpanel" aria-label="Ramas" className="flex flex-col gap-4">
                              {state.data.branches.length + state.data.remoteBranches.length > 6 && (
                                <div className="relative">
                                  <input
                                    type="search"
                                    value={branchQuery}
                                    onChange={(event) => setBranchQuery(event.target.value)}
                                    placeholder="Filtrar ramas por nombre o commit…"
                                    aria-label="Filtrar ramas"
                                    className="w-full rounded-control border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-ink-3 focus:border-line-strong focus:outline-none"
                                  />
                                </div>
                              )}

                              {/* Local branches */}
                              <section aria-label="Ramas locales">
                                <div className="mb-1.5 flex items-baseline justify-between">
                                  <h3 className="text-[12.5px] font-medium text-ink-2">
                                    Ramas locales
                                  </h3>
                                  <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                                    {filteredLocal.length}
                                    {branchQuery.trim() ? ` / ${state.data.branches.length}` : ""}
                                  </span>
                                </div>
                                {filteredLocal.length === 0 ? (
                                  <p className="rounded-control border border-line bg-surface px-3 py-2.5 text-[13px] text-ink-3">
                                    {branchQuery.trim()
                                      ? "Ninguna rama local coincide con el filtro."
                                      : "Sin ramas locales todavía."}
                                  </p>
                                ) : (
                                  <ul className="divide-y divide-line overflow-hidden rounded-control border border-line bg-canvas">
                                    {filteredLocal.map((branch) => {
                                      const isDefault =
                                        state.data.head.defaultBranch !== null &&
                                        branch.name === state.data.head.defaultBranch;
                                      return (
                                        <li
                                          key={branch.name}
                                          className={`px-3 py-2.5 ${branch.current ? "bg-surface" : ""}`}
                                        >
                                          <div className="flex items-start justify-between gap-2">
                                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                              <span
                                                aria-hidden="true"
                                                className={`size-2 shrink-0 rounded-full ${
                                                  branch.current ? "bg-accent" : "bg-faint"
                                                }`}
                                              />
                                              <span className="truncate font-mono text-[13px] font-medium text-ink">
                                                {branch.name}
                                              </span>
                                              {branch.current && (
                                                <span className="rounded-[3px] bg-accent-tint px-1.5 py-0.5 text-[10.5px] font-medium text-accent-ink">
                                                  actual
                                                </span>
                                              )}
                                              {isDefault && !branch.current && (
                                                <span className="rounded-[3px] bg-field px-1.5 py-0.5 text-[10.5px] font-medium text-ink-2">
                                                  base
                                                </span>
                                              )}
                                              {branch.merged && !branch.current && !isDefault && (
                                                <span className="rounded-[3px] bg-green-tint px-1.5 py-0.5 text-[10.5px] font-medium text-green">
                                                  fusionada
                                                </span>
                                              )}
                                              {branch.upstreamGone && (
                                                <span className="rounded-[3px] bg-orange-tint px-1.5 py-0.5 text-[10.5px] font-medium text-orange">
                                                  remota borrada
                                                </span>
                                              )}
                                              {branch.worktreePath && !branch.current && (
                                                <span
                                                  title={branch.worktreePath}
                                                  className="rounded-[3px] bg-field px-1.5 py-0.5 text-[10.5px] font-medium text-ink-2"
                                                >
                                                  worktree
                                                </span>
                                              )}
                                            </div>
                                            <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11.5px] tabular-nums">
                                              {branch.upstream ? (
                                                branch.upstreamGone ? (
                                                  <span className="text-orange">sin remota</span>
                                                ) : branch.ahead === 0 && branch.behind === 0 ? (
                                                  <span className="text-green">al día</span>
                                                ) : (
                                                  <>
                                                    {branch.ahead > 0 && (
                                                      <span className="text-green">↑{branch.ahead}</span>
                                                    )}
                                                    {branch.behind > 0 && (
                                                      <span className="text-orange">↓{branch.behind}</span>
                                                    )}
                                                  </>
                                                )
                                              ) : (
                                                <span className="text-ink-3">local</span>
                                              )}
                                            </div>
                                          </div>
                                          <div className="mt-1 flex items-baseline justify-between gap-2 pl-3.5 text-[12px]">
                                            <span className="min-w-0 flex-1 truncate text-ink-2">
                                              {branch.oid && (
                                                <span className="mr-1.5 font-mono text-[11.5px] text-ink-3">
                                                  {branch.oid}
                                                </span>
                                              )}
                                              {branch.subject || "Sin mensaje"}
                                            </span>
                                            {branch.committedAt > 0 && (
                                              <span className="shrink-0 text-[11px] tabular-nums text-ink-3">
                                                {formatGitRelativeTime(branch.committedAt)}
                                              </span>
                                            )}
                                          </div>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </section>

                              {/* Remote branches */}
                              {state.data.remoteBranches.length > 0 && (
                                <section aria-label="Ramas remotas">
                                  <button
                                    type="button"
                                    onClick={() => setRemotesExpanded((open) => !open)}
                                    aria-expanded={remotesExpanded || branchQuery.trim() !== ""}
                                    className="mb-1.5 flex w-full items-center justify-between rounded-control py-1 text-left text-[12.5px] font-medium text-ink-2 hover:text-ink"
                                  >
                                    <span className="inline-flex items-center gap-1.5">
                                      <svg
                                        width="13"
                                        height="13"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        aria-hidden="true"
                                        className={`transition-transform duration-150 ${
                                          remotesExpanded || branchQuery.trim() !== ""
                                            ? "rotate-90"
                                            : ""
                                        }`}
                                      >
                                        <path d="m9 18 6-6-6-6" />
                                      </svg>
                                      Ramas remotas
                                    </span>
                                    <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                                      {filteredRemote.length}
                                      {branchQuery.trim()
                                        ? ` / ${state.data.remoteBranches.length}`
                                        : ""}
                                    </span>
                                  </button>
                                  {(remotesExpanded || branchQuery.trim() !== "") && (
                                    filteredRemote.length === 0 ? (
                                      <p className="rounded-control border border-line bg-surface px-3 py-2 text-[12.5px] text-ink-3">
                                        Ninguna rama remota coincide con el filtro.
                                      </p>
                                    ) : (
                                      <ul className="divide-y divide-line overflow-hidden rounded-control border border-line bg-canvas">
                                        {filteredRemote.map((branch) => (
                                          <li key={branch.name} className="px-3 py-2">
                                            <div className="flex items-baseline justify-between gap-2">
                                              <span className="min-w-0 truncate font-mono text-[12.5px] text-ink">
                                                {branch.name}
                                              </span>
                                              {branch.committedAt > 0 && (
                                                <span className="shrink-0 text-[11px] tabular-nums text-ink-3">
                                                  {formatGitRelativeTime(branch.committedAt)}
                                                </span>
                                              )}
                                            </div>
                                            <p className="mt-0.5 truncate text-[12px] text-ink-2">
                                              {branch.oid && (
                                                <span className="mr-1.5 font-mono text-[11px] text-ink-3">
                                                  {branch.oid}
                                                </span>
                                              )}
                                              {branch.subject || "Sin mensaje"}
                                            </p>
                                          </li>
                                        ))}
                                      </ul>
                                    )
                                  )}
                                </section>
                              )}
                            </div>
                          );

                        case "changes":
                          return (
                            <div role="tabpanel" aria-label="Cambios" className="flex flex-col gap-4">
                              {state.data.workingTree.clean ? (
                                <div className="flex flex-col items-center justify-center rounded-control border border-line bg-surface px-4 py-8 text-center">
                                  <span className="inline-flex size-9 items-center justify-center rounded-full bg-green-tint text-green">
                                    <svg
                                      width="18"
                                      height="18"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      aria-hidden="true"
                                    >
                                      <path d="M20 6 9 17l-5-5" />
                                    </svg>
                                  </span>
                                  <p className="mt-2.5 text-[14px] font-medium text-ink">
                                    Árbol de trabajo limpio
                                  </p>
                                  <p className="mt-1 text-[12.5px] text-ink-3">
                                    No hay archivos modificados ni sin seguimiento en{" "}
                                    <span className="font-mono text-ink-2">
                                      {state.data.head.branch ?? "HEAD"}
                                    </span>
                                    .
                                  </p>
                                </div>
                              ) : (
                                <>
                                  <FileChangeGroup
                                    title="Conflictos"
                                    count={state.data.workingTree.counts.conflicted}
                                    items={state.data.workingTree.conflicted}
                                    tone="text-red"
                                  />
                                  <FileChangeGroup
                                    title="En stage"
                                    count={state.data.workingTree.counts.staged}
                                    items={state.data.workingTree.staged}
                                    tone="text-green"
                                  />
                                  <FileChangeGroup
                                    title="Modificados sin stage"
                                    count={state.data.workingTree.counts.unstaged}
                                    items={state.data.workingTree.unstaged}
                                    tone="text-orange"
                                  />
                                  <FileChangeGroup
                                    title="Sin seguimiento"
                                    count={state.data.workingTree.counts.untracked}
                                    items={state.data.workingTree.untracked}
                                    tone="text-ink-2"
                                  />
                                  {state.data.workingTree.truncated && (
                                    <p className="text-[12px] text-ink-3">
                                      Lista acotada a los primeros 200 archivos por categoría.
                                    </p>
                                  )}
                                </>
                              )}
                            </div>
                          );

                        case "repo":
                          return (
                            <div role="tabpanel" aria-label="Detalles del repositorio" className="flex flex-col gap-5">
                              {/* Worktrees */}
                              <section aria-label="Worktrees">
                                <div className="mb-1.5 flex items-baseline justify-between">
                                  <h3 className="text-[12.5px] font-medium text-ink-2">Worktrees</h3>
                                  <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                                    {state.data.worktrees.length}
                                  </span>
                                </div>
                                {state.data.worktrees.length === 0 ? (
                                  <p className="rounded-control border border-line bg-surface px-3 py-2 text-[12.5px] text-ink-3">
                                    Sin información de worktrees.
                                  </p>
                                ) : (
                                  <ul className="divide-y divide-line overflow-hidden rounded-control border border-line bg-canvas">
                                    {state.data.worktrees.map((wt) => (
                                      <li key={wt.path} className="px-3 py-2">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span className="font-mono text-[12.5px] font-medium text-ink">
                                            {wt.detached
                                              ? "HEAD desacoplado"
                                              : wt.branch ?? (wt.bare ? "bare" : "sin rama")}
                                          </span>
                                          {wt.isMain && (
                                            <span className="rounded-[3px] bg-accent-tint px-1.5 py-0.5 text-[10.5px] font-medium text-accent-ink">
                                              principal
                                            </span>
                                          )}
                                          {wt.locked && (
                                            <span className="rounded-[3px] bg-orange-tint px-1.5 py-0.5 text-[10.5px] font-medium text-orange">
                                              bloqueado
                                            </span>
                                          )}
                                          {wt.prunable && (
                                            <span className="rounded-[3px] bg-red-tint px-1.5 py-0.5 text-[10.5px] font-medium text-red">
                                              podable
                                            </span>
                                          )}
                                          {wt.oid && (
                                            <span className="ml-auto font-mono text-[11px] tabular-nums text-ink-3">
                                              {wt.oid}
                                            </span>
                                          )}
                                        </div>
                                        <p
                                          title={wt.path}
                                          className="mt-0.5 truncate font-mono text-[11.5px] text-ink-3"
                                        >
                                          {wt.path}
                                        </p>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </section>

                              {/* Stashes */}
                              <section aria-label="Stashes">
                                <div className="mb-1.5 flex items-baseline justify-between">
                                  <h3 className="text-[12.5px] font-medium text-ink-2">Stashes</h3>
                                  <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                                    {state.data.stashes.length}
                                  </span>
                                </div>
                                {state.data.stashes.length === 0 ? (
                                  <p className="rounded-control border border-line bg-surface px-3 py-2 text-[12.5px] text-ink-3">
                                    Sin stashes guardados.
                                  </p>
                                ) : (
                                  <ul className="divide-y divide-line overflow-hidden rounded-control border border-line bg-canvas">
                                    {state.data.stashes.map((stash) => (
                                      <li key={stash.ref} className="px-3 py-2">
                                        <div className="flex items-baseline justify-between gap-2">
                                          <span className="font-mono text-[12px] font-medium text-ink">
                                            {stash.ref}
                                          </span>
                                          {stash.createdAt > 0 && (
                                            <span className="shrink-0 text-[11px] tabular-nums text-ink-3">
                                              {formatGitRelativeTime(stash.createdAt)}
                                            </span>
                                          )}
                                        </div>
                                        <p className="mt-0.5 truncate text-[12.5px] text-ink-2">
                                          {stash.message}
                                        </p>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </section>

                              {/* Tags */}
                              <section aria-label="Tags">
                                <div className="mb-1.5 flex items-baseline justify-between">
                                  <h3 className="text-[12.5px] font-medium text-ink-2">Tags recientes</h3>
                                  <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                                    {state.data.tags.length}
                                  </span>
                                </div>
                                {state.data.tags.length === 0 ? (
                                  <p className="rounded-control border border-line bg-surface px-3 py-2 text-[12.5px] text-ink-3">
                                    Sin tags en este repositorio.
                                  </p>
                                ) : (
                                  <ul className="divide-y divide-line overflow-hidden rounded-control border border-line bg-canvas">
                                    {state.data.tags.map((tag) => (
                                      <li key={tag.name} className="px-3 py-2">
                                        <div className="flex items-baseline justify-between gap-2">
                                          <span className="truncate font-mono text-[12.5px] font-medium text-ink">
                                            {tag.name}
                                          </span>
                                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-3">
                                            {tag.oid}
                                            {tag.createdAt > 0
                                              ? ` · ${formatGitRelativeTime(tag.createdAt)}`
                                              : ""}
                                          </span>
                                        </div>
                                        {tag.subject && (
                                          <p className="mt-0.5 truncate text-[12px] text-ink-2">
                                            {tag.subject}
                                          </p>
                                        )}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </section>

                              {/* Remotes */}
                              <section aria-label="Remotos">
                                <div className="mb-1.5 flex items-baseline justify-between">
                                  <h3 className="text-[12.5px] font-medium text-ink-2">Remotos</h3>
                                  <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
                                    {state.data.remotes.length}
                                  </span>
                                </div>
                                {state.data.remotes.length === 0 ? (
                                  <p className="rounded-control border border-line bg-surface px-3 py-2 text-[12.5px] text-ink-3">
                                    Sin remotos configurados.
                                  </p>
                                ) : (
                                  <ul className="divide-y divide-line overflow-hidden rounded-control border border-line bg-canvas">
                                    {state.data.remotes.map((remote) => (
                                      <li key={remote.name} className="px-3 py-2">
                                        <span className="font-mono text-[12.5px] font-medium text-ink">
                                          {remote.name}
                                        </span>
                                        <p
                                          title={remote.url}
                                          className="mt-0.5 truncate font-mono text-[11.5px] text-ink-3"
                                        >
                                          {remote.url}
                                        </p>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </section>
                            </div>
                          );
                      }
                    })()}
                  </div>
                );
            }
          })()}
        </div>

        {/* Footer */}
        <footer className="flex shrink-0 items-center justify-between border-t border-line bg-surface px-4 py-2 text-[11.5px] text-ink-3">
          <span className="tabular-nums">
            {snapshot && snapshot.fetchedAt > 0
              ? `Actualizado a las ${formatClockTime(snapshot.fetchedAt)}`
              : "Consultando repositorio…"}
          </span>
          <span>Solo lectura</span>
        </footer>
      </aside>
    </div>
  );

  return createPortal(drawer, document.body);
}

function FileChangeGroup({
  title,
  count,
  items,
  tone
}: {
  title: string;
  count: number;
  items: readonly GitFileChange[];
  tone: string;
}) {
  if (count === 0) return null;
  return (
    <section aria-label={title}>
      <div className="mb-1.5 flex items-baseline justify-between">
        <h3 className={`text-[12.5px] font-medium ${tone}`}>{title}</h3>
        <span className="font-mono text-[11.5px] tabular-nums text-ink-3">{count}</span>
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-control border border-line bg-canvas">
        {items.map((item) => {
          const { dir, file } = splitGitPath(item.path);
          return (
            <li key={`${item.status}:${item.path}`} className="flex items-center gap-2 px-3 py-1.5">
              <span
                className={`inline-flex w-5 shrink-0 items-center justify-center rounded-[3px] py-0.5 font-mono text-[11px] font-semibold ${CHANGE_BADGE_TONE[item.status]}`}
              >
                {item.status}
              </span>
              <span
                title={item.origPath ? `${item.origPath} → ${item.path}` : item.path}
                className="min-w-0 flex-1 truncate font-mono text-[12px]"
              >
                {dir && <span className="text-ink-3">{dir}</span>}
                <span className="text-ink">{file}</span>
                {item.origPath && (
                  <span className="ml-1.5 text-[11px] text-ink-3">← {item.origPath}</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
