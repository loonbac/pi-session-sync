"use client";

import { useCallback, useEffect, useState } from "react";
import InlineAlert from "./primitives/InlineAlert";
import { authHeaders } from "../lib/auth-headers";
import { withViewTransition } from "../lib/view-transition";
import { renderMarkdown } from "../lib/markdown";
import ThemeToggle from "./ThemeToggle";

export interface EngramProjectCount {
  project: string;
  count: number;
}

export interface EngramMeta {
  dbPath: string;
  size: number;
  mtime: string | null;
  total: number;
  sessions: number;
  projects: EngramProjectCount[];
}

interface EngramTypeCount {
  type: string;
  count: number;
}

interface EngramRecentItem {
  id: number;
  type: string;
  title: string;
  project: string;
  createdAt: string;
}

interface EngramStats {
  memories: number;
  sessions: number;
  pinned: number;
  weekMemories: number;
  recent: EngramRecentItem[];
}

interface EngramObservationSummary {
  id: number;
  type: string;
  title: string;
  excerpt: string;
  project: string;
  scope: string;
  topicKey: string | null;
  pinned: boolean;
  revisionCount: number;
  createdAt: string;
}

interface EngramObservationsPage {
  total: number;
  types: EngramTypeCount[];
  items: EngramObservationSummary[];
}

interface EngramObservationVersion {
  version: number;
  title: string | null;
  content: string;
  createdAt: string;
}

interface EngramBriefObservation {
  id: number;
  type: string;
  title: string;
}

interface EngramObservationRelation extends EngramBriefObservation {
  relation: string;
}

interface EngramObservationDetail {
  obs: {
    id: number;
    type: string;
    title: string;
    content: string;
    project: string;
    scope: string;
    topicKey: string | null;
    revisionCount: number;
    pinned: boolean;
    createdAt: string;
    updatedAt: string;
  };
  versions: EngramObservationVersion[];
  relations: EngramObservationRelation[];
  sameTopic: EngramBriefObservation[];
}

type EngramLoadState =
  | { kind: "loading" }
  | { kind: "unavailable"; message: string; dbPath?: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; meta: EngramMeta };

type EngramRoute =
  | { kind: "overview" }
  | { kind: "project"; project: string }
  | {
      kind: "detail";
      observationId: number;
      returnTo: { kind: "overview" } | { kind: "project"; project: string };
    };

function projectLabel(project: string): string {
  return project || "(sin proyecto)";
}

/** One memory row skeleton: per-field shimmer bars mirror the real row geometry. */
function MemoryRowSkeleton() {
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3.5" aria-hidden="true">
      <span className="relative w-28">
        <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
        <span className="invisible relative block text-[11.5px] leading-[1.4]">decision · Hoy</span>
      </span>
      <span className="relative w-3/4">
        <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
        <span className="invisible relative block text-[14.5px] font-medium leading-snug">
          Título de la memoria ocupando su lugar real
        </span>
      </span>
      <div className="flex flex-col gap-1">
        <span className="relative w-full">
          <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
          <span className="invisible relative block text-[13px] leading-relaxed">Primera línea del extracto</span>
        </span>
        <span className="relative w-2/3">
          <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
          <span className="invisible relative block text-[13px] leading-relaxed">Segunda línea del extracto</span>
        </span>
      </div>
    </div>
  );
}

/** Overview project row skeleton: single-line name + count + chevron, like the real row. */
function ProjectRowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-4 py-3" aria-hidden="true">
      <span className="relative min-w-0 flex-1 max-w-[160px]">
        <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
        <span className="invisible relative block truncate text-[14px] font-medium leading-snug">proyecto</span>
      </span>
      <span className="relative ml-auto shrink-0">
        <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
        <span className="invisible relative text-[13px] leading-snug">127</span>
      </span>
      <span className="relative size-[14px] shrink-0">
        <span className="anim-skeleton absolute inset-0 rounded-[3px]" />
      </span>
    </div>
  );
}

/** Overview recents row skeleton: single-line title + project/date meta at right. */
function RecentRowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5" aria-hidden="true">
      <span className="relative min-w-0 flex-1 max-w-[260px]">
        <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
        <span className="invisible relative block truncate text-[13.5px] leading-snug">título de la memoria reciente</span>
      </span>
      <span className="relative ml-auto hidden shrink-0 sm:inline-block">
        <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
        <span className="invisible relative text-[12px] leading-snug">proyecto</span>
      </span>
      <span className="relative shrink-0">
        <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
        <span className="invisible relative text-[12px] leading-snug">30 dic 2026</span>
      </span>
    </div>
  );
}

function MemoryListSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
      <MemoryRowSkeleton />
      <MemoryRowSkeleton />
      <MemoryRowSkeleton />
      <MemoryRowSkeleton />
    </div>
  );
}

function formatDate(raw: string | null | undefined): string {
  if (!raw) return "";
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" });
}

export default function EngramView({
  token,
  embedded = false,
  onBack
}: {
  token: string;
  embedded?: boolean;
  onBack?: () => void;
}) {
  const [loadState, setLoadState] = useState<EngramLoadState>({ kind: "loading" });
  const [route, setRoute] = useState<EngramRoute>({ kind: "overview" });
  const [refreshTick, setRefreshTick] = useState(0);

  const [stats, setStats] = useState<EngramStats | null>(null);
  const [globalSearchDraft, setGlobalSearchDraft] = useState("");
  const [globalSearchQuery, setGlobalSearchQuery] = useState("");
  const [globalResults, setGlobalResults] = useState<EngramObservationSummary[] | null>(null);

  const [projectSearchDraft, setProjectSearchDraft] = useState("");
  const [projectSearchQuery, setProjectSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [projectPage, setProjectPage] = useState<EngramObservationsPage | null>(null);

  const [detail, setDetail] = useState<EngramObservationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setGlobalSearchQuery(globalSearchDraft.trim()), 200);
    return () => clearTimeout(t);
  }, [globalSearchDraft]);

  useEffect(() => {
    const t = setTimeout(() => setProjectSearchQuery(projectSearchDraft.trim()), 200);
    return () => clearTimeout(t);
  }, [projectSearchDraft]);

  const fetchJson = useCallback(
    async <T,>(
      url: string
    ): Promise<{ ok: true; data: T } | { ok: false; status: number; body: Record<string, unknown> }> => {
      const response = await fetch(url, {
        headers: authHeaders(token),
        cache: "no-store"
      });
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) return { ok: false, status: response.status, body };
      return { ok: true, data: body as T };
    },
    [token]
  );

  // Load meta + overview stats
  useEffect(() => {
    let cancelled = false;
    setLoadState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    void (async () => {
      try {
        const metaRes = await fetchJson<EngramMeta>("./engram/meta");
        if (cancelled) return;
        if (!metaRes.ok) {
          if (metaRes.status === 503 && metaRes.body.error === "db_missing") {
            setLoadState({
              kind: "unavailable",
              message: "No se encontró ninguna base de datos de Engram en esta máquina.",
              dbPath: typeof metaRes.body.dbPath === "string" ? metaRes.body.dbPath : undefined
            });
            return;
          }
          setLoadState({
            kind: "error",
            message:
              typeof metaRes.body.message === "string"
                ? metaRes.body.message
                : `Error HTTP ${metaRes.status}`
          });
          return;
        }
        withViewTransition(() => setLoadState({ kind: "ready", meta: metaRes.data }));
        const statsRes = await fetchJson<EngramStats>("./engram/stats");
        if (!cancelled && statsRes.ok) setStats(statsRes.data);
      } catch {
        if (!cancelled) {
          setLoadState({ kind: "error", message: "No se pudo consultar la memoria Engram del daemon." });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchJson, refreshTick]);

  // Global search on overview
  useEffect(() => {
    if (loadState.kind !== "ready" || route.kind !== "overview") return;
    if (!globalSearchQuery) {
      setGlobalResults(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const params = new URLSearchParams({ q: globalSearchQuery, limit: "40" });
      const res = await fetchJson<EngramObservationsPage>(`./engram/observations?${params.toString()}`);
      if (!cancelled && res.ok) setGlobalResults(res.data.items);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadState.kind, route.kind, globalSearchQuery, refreshTick, fetchJson]);

  // Project memories list
  const activeProject = route.kind === "project" ? route.project : null;
  useEffect(() => {
    if (loadState.kind !== "ready" || activeProject === null) return;
    let cancelled = false;
    void (async () => {
      const params = new URLSearchParams({ project: activeProject });
      if (typeFilter) params.set("type", typeFilter);
      if (projectSearchQuery) params.set("q", projectSearchQuery);
      const res = await fetchJson<EngramObservationsPage>(`./engram/observations?${params.toString()}`);
      if (!cancelled && res.ok) withViewTransition(() => setProjectPage(res.data));
    })();
    return () => {
      cancelled = true;
    };
  }, [loadState.kind, activeProject, typeFilter, projectSearchQuery, refreshTick, fetchJson]);

  // Observation reading detail
  const activeObsId = route.kind === "detail" ? route.observationId : null;
  useEffect(() => {
    if (loadState.kind !== "ready" || activeObsId === null) {
      if (activeObsId === null) setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setVersionsOpen(false);
    void (async () => {
      const res = await fetchJson<EngramObservationDetail>(`./engram/observations/${activeObsId}`);
      if (!cancelled) {
        withViewTransition(() => {
          setDetail(res.ok ? res.data : null);
          setDetailLoading(false);
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadState.kind, activeObsId, refreshTick, fetchJson]);

  const openProject = (project: string) => {
    setProjectSearchDraft("");
    setProjectSearchQuery("");
    setTypeFilter("");
    setProjectPage(null);
    setRoute({ kind: "project", project });
  };

  const openMemory = (
    observationId: number,
    returnTo: { kind: "overview" } | { kind: "project"; project: string }
  ) => {
    setRoute({ kind: "detail", observationId, returnTo });
  };

  return (
    <section
      aria-label="Memoria Engram"
      className="anim-chat-enter flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas"
    >
      {!embedded && (
        <header className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-3 py-2.5">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Volver a sesiones"
              className="btn-spring flex size-9 shrink-0 items-center justify-center rounded-full text-ink-2 hover:bg-hover hover:text-ink"
            >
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
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink">
              Memoria Engram
            </h1>
          </div>
          <ThemeToggle />
        </header>
      )}

      {loadState.kind === "loading" && (
        <div className="min-h-0 flex-1 overflow-y-auto" role="status" aria-label="Cargando memorias">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-7">
            <div className="flex flex-wrap items-baseline justify-between gap-2" aria-hidden="true">
              <div className="relative">
                <div className="anim-skeleton absolute inset-0 rounded-[6px]" />
                <p className="invisible relative px-2 py-0.5 text-[13px] leading-[1.45]">
                  127 memorias · 11 proyectos · +10 esta semana
                </p>
              </div>
              <p className="invisible text-[12.5px] leading-[1.45]">Actualizar</p>
            </div>
            <div className="relative flex h-9 items-center rounded-[10px] border border-line bg-surface px-3.5" aria-hidden="true">
              <div className="anim-skeleton absolute inset-0 rounded-[10px]" />
              <p className="invisible relative text-[13.5px] leading-snug">Buscar memorias…</p>
            </div>
            <div className="flex flex-col gap-2">
              <h2 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Proyectos</h2>
              <div className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
                <ProjectRowSkeleton />
                <ProjectRowSkeleton />
                <ProjectRowSkeleton />
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <h2 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">Recientes</h2>
              <div className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
                <RecentRowSkeleton />
                <RecentRowSkeleton />
                <RecentRowSkeleton />
                <RecentRowSkeleton />
              </div>
            </div>
          </div>
        </div>
      )}

      {loadState.kind === "unavailable" && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <p className="text-[15px] font-medium text-ink">{loadState.message}</p>
          {loadState.dbPath && (
            <p className="font-mono text-[12px] text-ink-3">{loadState.dbPath}</p>
          )}
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            className="btn-spring mt-2 rounded-[8px] border border-line bg-surface px-3 py-1.5 text-[13px] text-ink hover:bg-hover"
          >
            Reintentar
          </button>
        </div>
      )}

      {loadState.kind === "error" && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <InlineAlert role="alert" message={loadState.message} className="max-w-md text-left" />
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            className="btn-spring rounded-[8px] border border-line bg-surface px-3.5 py-2 text-[13px] font-medium text-ink hover:bg-hover"
          >
            Reintentar
          </button>
        </div>
      )}

      {loadState.kind === "ready" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div key={`${route.kind}:${activeProject ?? ""}:${activeObsId ?? ""}`} className="anim-view-enter mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-7">
            {(() => {
              switch (route.kind) {
                case "overview":
                  return (
                    <>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px] text-ink-3">
                          <span>
                            <strong className="font-semibold tabular-nums text-ink">
                              {loadState.meta.total.toLocaleString("es")}
                            </strong>{" "}
                            memorias
                          </span>
                          <span>
                            <strong className="font-semibold tabular-nums text-ink">
                              {loadState.meta.projects.length}
                            </strong>{" "}
                            proyectos
                          </span>
                          {stats && stats.weekMemories > 0 && (
                            <span className="tabular-nums">+{stats.weekMemories} esta semana</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setRefreshTick((n) => n + 1)}
                          aria-label="Actualizar memorias"
                          className="btn-spring text-[12.5px] text-ink-3 hover:text-ink"
                        >
                          Actualizar
                        </button>
                      </div>

                      <input
                        type="search"
                        value={globalSearchDraft}
                        onChange={(event) => setGlobalSearchDraft(event.target.value)}
                        placeholder="Buscar memorias…"
                        aria-label="Buscar memorias"
                        className="h-9 w-full rounded-[10px] border border-line bg-surface px-3.5 text-[13.5px] text-ink placeholder:text-ink-3 outline-none focus:border-accent"
                      />

                      {globalSearchQuery ? (
                        <div className="flex flex-col gap-2">
                          <h2 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">
                            Resultados ({globalResults ? globalResults.length : "…"})
                          </h2>
                          {globalResults && globalResults.length === 0 ? (
                            <p className="py-4 text-[13.5px] text-ink-3">
                              Sin resultados para «{globalSearchQuery}».
                            </p>
                          ) : (
                            <div className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
                              {(globalResults ?? []).map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => openMemory(item.id, { kind: "overview" })}
                                  className="flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-hover/60"
                                >
                                  <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
                                    <span className="font-medium text-ink-2">{item.type}</span>
                                    <span>·</span>
                                    <span>{projectLabel(item.project)}</span>
                                    <span className="ml-auto tabular-nums">{formatDate(item.createdAt)}</span>
                                  </div>
                                  <p className="text-[14px] font-medium text-ink">{item.title}</p>
                                  <p className="line-clamp-2 text-[12.5px] leading-relaxed text-ink-3">
                                    {item.excerpt}
                                  </p>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-col gap-2">
                            <h2 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">
                              Proyectos
                            </h2>
                            <div className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
                              {loadState.meta.projects.map((entry) => (
                                <button
                                  key={entry.project || "__empty__"}
                                  type="button"
                                  onClick={() => openProject(entry.project)}
                                  className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-hover/60"
                                >
                                  <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">
                                    {projectLabel(entry.project)}
                                  </span>
                                  <span className="shrink-0 text-[13px] tabular-nums text-ink-3">
                                    {entry.count.toLocaleString("es")}
                                  </span>
                                  <svg
                                    width="14"
                                    height="14"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                    className="shrink-0 text-ink-3"
                                  >
                                    <path d="M9 18l6-6-6-6" />
                                  </svg>
                                </button>
                              ))}
                            </div>
                          </div>

                          {stats && stats.recent.length > 0 && (
                            <div className="flex flex-col gap-2">
                              <h2 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">
                                Recientes
                              </h2>
                              <div className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
                                {stats.recent.slice(0, 6).map((item) => (
                                  <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => openMemory(item.id, { kind: "overview" })}
                                    className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover/60"
                                  >
                                    <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink">
                                      {item.title}
                                    </span>
                                    <span className="hidden shrink-0 text-[12px] text-ink-3 sm:inline">
                                      {projectLabel(item.project)}
                                    </span>
                                    <span className="shrink-0 text-[12px] tabular-nums text-ink-3">
                                      {formatDate(item.createdAt)}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </>
                  );

                case "project":
                  return (
                    <>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setRoute({ kind: "overview" })}
                          className="btn-spring inline-flex items-center gap-1 rounded-[8px] px-2 py-1 text-[13px] text-ink-2 hover:bg-hover hover:text-ink"
                        >
                          <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M15 18l-6-6 6-6" />
                          </svg>
                          Resumen
                        </button>
                        <span className="text-ink-3">/</span>
                        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.015em] text-ink">
                          {projectLabel(route.project)}
                        </h2>
                        {projectPage && (
                          <span className="shrink-0 text-[12.5px] tabular-nums text-ink-3">
                            {projectPage.total.toLocaleString("es")}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-col gap-2.5">
                        <input
                          type="search"
                          value={projectSearchDraft}
                          onChange={(event) => setProjectSearchDraft(event.target.value)}
                          placeholder={`Buscar en ${projectLabel(route.project)}…`}
                          aria-label="Buscar memorias del proyecto"
                          className="h-9 w-full rounded-[10px] border border-line bg-surface px-3.5 text-[13.5px] text-ink placeholder:text-ink-3 outline-none focus:border-accent"
                        />
                        {projectPage && projectPage.types.length > 1 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setTypeFilter("")}
                              className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${
                                typeFilter === ""
                                  ? "bg-ink text-canvas"
                                  : "border border-line bg-surface text-ink-2 hover:bg-hover"
                              }`}
                            >
                              Todas
                            </button>
                            {projectPage.types.slice(0, 7).map((t) => (
                              <button
                                key={t.type}
                                type="button"
                                onClick={() => setTypeFilter((cur) => (cur === t.type ? "" : t.type))}
                                className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${
                                  typeFilter === t.type
                                    ? "bg-ink text-canvas"
                                    : "border border-line bg-surface text-ink-2 hover:bg-hover"
                                }`}
                              >
                                {t.type} ({t.count})
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {!projectPage ? (
                        <MemoryListSkeleton label="Cargando memorias" />
                      ) : projectPage.items.length === 0 ? (
                        <p className="py-4 text-[13.5px] text-ink-3">Sin memorias para este filtro.</p>
                      ) : (
                        <div className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
                          {projectPage.items.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                openMemory(item.id, { kind: "project", project: route.project })
                              }
                              className="flex w-full flex-col gap-1 px-4 py-3.5 text-left transition-colors hover:bg-hover/60"
                            >
                              <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
                                <span className="font-medium text-ink-2">{item.type}</span>
                                {item.pinned && <span>· Fijada</span>}
                                {item.revisionCount > 1 && (
                                  <span className="tabular-nums">· v{item.revisionCount}</span>
                                )}
                                <span className="ml-auto tabular-nums">{formatDate(item.createdAt)}</span>
                              </div>
                              <p className="text-[14.5px] font-medium leading-snug text-ink">
                                {item.title}
                              </p>
                              <p className="line-clamp-2 text-[13px] leading-relaxed text-ink-3">
                                {item.excerpt}
                              </p>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  );

                case "detail":
                  return (
                    <>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setRoute(route.returnTo)}
                          className="btn-spring inline-flex items-center gap-1 rounded-[8px] px-2 py-1 text-[13px] text-ink-2 hover:bg-hover hover:text-ink"
                        >
                          <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M15 18l-6-6 6-6" />
                          </svg>
                          {route.returnTo.kind === "project"
                            ? projectLabel(route.returnTo.project)
                            : "Resumen"}
                        </button>
                      </div>

                      {detailLoading ? (
                        <article className="flex flex-col gap-5 rounded-[14px] border border-line bg-surface px-5 py-6 sm:px-7" role="status" aria-label="Cargando memoria">
                          <header className="flex flex-col gap-2 border-b border-line pb-4" aria-hidden="true">
                            <div className="relative">
                              <div className="anim-skeleton absolute inset-0 rounded-[6px]" />
                              <p className="invisible relative px-1.5 py-0.5 text-[12px] leading-[1.45]">
                                decision · port · 30 dic 2026
                              </p>
                            </div>
                            <div className="relative">
                              <div className="anim-skeleton absolute inset-0 rounded-[8px]" />
                              <h1 className="invisible relative px-2 py-1 text-[20px] font-semibold leading-snug tracking-[-0.02em]">
                                Título de la memoria ocupando su lugar real mientras abre el detalle
                              </h1>
                            </div>
                            <div className="relative w-fit">
                              <div className="anim-skeleton absolute inset-0 rounded-[6px]" />
                              <p className="invisible relative px-1.5 py-0.5 font-mono text-[12px] leading-[1.45]">
                                clave-del-tema
                              </p>
                            </div>
                          </header>
                          <div className="relative" aria-hidden="true">
                            <div className="anim-skeleton absolute inset-0 rounded-[8px]" />
                            <p className="invisible relative px-2 py-1 text-[14.5px] leading-[1.7]">
                              Cuerpo invisible de la memoria con varias líneas de texto para reservar el alto real del artículo y que el detalle no salte al terminar de cargar desde Engram en esta misma vista, conservando el ritmo de lectura del contenido real
                            </p>
                          </div>
                        </article>
                      ) : !detail ? (
                        <p className="py-4 text-[13.5px] text-ink-3">No se encontró esta memoria.</p>
                      ) : (
                        <article className="flex flex-col gap-5 rounded-[14px] border border-line bg-surface px-5 py-6 sm:px-7">
                          <header className="flex flex-col gap-2 border-b border-line pb-4">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">
                              <span className="font-medium text-ink-2">{detail.obs.type}</span>
                              <span>·</span>
                              <button
                                type="button"
                                onClick={() => openProject(detail.obs.project)}
                                className="hover:text-ink hover:underline"
                              >
                                {projectLabel(detail.obs.project)}
                              </button>
                              {detail.obs.pinned && (
                                <>
                                  <span>·</span>
                                  <span>Fijada</span>
                                </>
                              )}
                              {detail.obs.revisionCount > 1 && (
                                <>
                                  <span>·</span>
                                  <span className="tabular-nums">v{detail.obs.revisionCount}</span>
                                </>
                              )}
                              <span className="ml-auto tabular-nums">
                                {formatDate(detail.obs.updatedAt)}
                              </span>
                            </div>
                            <h1 className="text-[20px] font-semibold leading-snug tracking-[-0.02em] text-ink">
                              {detail.obs.title}
                            </h1>
                            {detail.obs.topicKey && (
                              <p className="font-mono text-[12px] text-ink-3">{detail.obs.topicKey}</p>
                            )}
                          </header>

                          <div
                            className="prose-chat text-[14.5px] leading-[1.7] text-ink"
                            dangerouslySetInnerHTML={{ __html: renderMarkdown(detail.obs.content) }}
                          />

                          {detail.versions.length > 0 && (
                            <div className="border-t border-line pt-4">
                              <button
                                type="button"
                                onClick={() => setVersionsOpen((o) => !o)}
                                className="flex w-full items-center justify-between text-[13px] font-medium text-ink-2 hover:text-ink"
                              >
                                <span>Historial de versiones ({detail.versions.length})</span>
                                <span className="text-[12px] text-ink-3">
                                  {versionsOpen ? "Ocultar" : "Ver"}
                                </span>
                              </button>
                              {versionsOpen && (
                                <div className="mt-3 flex flex-col gap-3">
                                  {detail.versions.map((ver) => (
                                    <div key={ver.version} className="rounded-[10px] bg-inset/60 p-3">
                                      <div className="mb-1.5 flex items-center justify-between text-[12px] text-ink-3">
                                        <span className="font-medium text-ink-2">
                                          v{ver.version}
                                          {ver.title ? ` — ${ver.title}` : ""}
                                        </span>
                                        <span className="tabular-nums">{formatDate(ver.createdAt)}</span>
                                      </div>
                                      <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-ink-2">
                                        {ver.content}
                                      </pre>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}

                          {(detail.relations.length > 0 || detail.sameTopic.length > 0) && (
                            <div className="flex flex-col gap-2 border-t border-line pt-4">
                              <h2 className="text-[12px] font-medium uppercase tracking-wide text-ink-3">
                                Relacionadas
                              </h2>
                              <div className="flex flex-col gap-1">
                                {[...detail.relations, ...detail.sameTopic].map((item) => (
                                  <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => openMemory(item.id, route.returnTo)}
                                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[13px] text-ink-2 hover:bg-hover hover:text-ink"
                                  >
                                    <span className="shrink-0 text-[11.5px] text-ink-3">{item.type}</span>
                                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </article>
                      )}
                    </>
                  );
              }
            })()}
          </div>
        </div>
      )}
    </section>
  );
}
