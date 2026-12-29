"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { authHeaders } from "../lib/auth-headers";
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

interface EngramActivityDay {
  day: string;
  count: number;
}

interface EngramRecentItem {
  id: number;
  type: string;
  title: string;
  project: string;
  createdAt: string;
}

interface EngramLastSession {
  id: string;
  project: string;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  prompts: string[];
  saved: number;
}

interface EngramStats {
  memories: number;
  sessions: number;
  pinned: number;
  revisions: number;
  prompts: number;
  weekMemories: number;
  weekSessions: number;
  byType: EngramTypeCount[];
  activity: EngramActivityDay[];
  recent: EngramRecentItem[];
  lastSession: EngramLastSession | null;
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
  sessionId: string;
  createdAt: string;
  updatedAt: string;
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
  reason: string | null;
  confidence: number | null;
}

interface EngramSessionBrief {
  id: string;
  project: string;
  directory: string;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
}

interface EngramObservationDetail {
  obs: {
    id: number;
    syncId: string | null;
    sessionId: string;
    type: string;
    title: string;
    content: string;
    toolName: string | null;
    project: string;
    scope: string;
    topicKey: string | null;
    revisionCount: number;
    duplicateCount: number;
    lastSeenAt: string | null;
    pinned: boolean;
    createdAt: string;
    updatedAt: string;
  };
  versions: EngramObservationVersion[];
  session: EngramSessionBrief | null;
  relations: EngramObservationRelation[];
  sameTopic: EngramBriefObservation[];
  sameSession: EngramBriefObservation[];
}

interface EngramSessionRecord extends EngramSessionBrief {
  prompts: Array<{ content: string; createdAt: string }>;
  observations: EngramBriefObservation[];
}

interface EngramGraphNode {
  id: number;
  type: string;
  title: string;
  project: string;
  topicKey: string | null;
  createdAt: string;
}

interface EngramGraphEdge {
  a: number;
  b: number;
  kind: "relation" | "topic" | "session";
  label: string;
}

interface EngramGraphData {
  nodes: EngramGraphNode[];
  edges: EngramGraphEdge[];
}

type EngramTab = "overview" | "memories" | "sessions" | "graph";

type EngramLoadState =
  | { kind: "loading" }
  | { kind: "unavailable"; message: string; dbPath?: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; meta: EngramMeta };

const ALL_PROJECTS = "__ALL__";

const TYPE_TONES: Record<string, string> = {
  decision: "bg-accent-tint text-accent-ink",
  architecture: "bg-accent-tint text-accent-ink",
  bugfix: "bg-red/12 text-red",
  discovery: "bg-amber/15 text-ink",
  pattern: "bg-emerald/15 text-ink",
  config: "bg-inset text-ink-2",
  preference: "bg-inset text-ink-2"
};

function typeTone(type: string): string {
  return TYPE_TONES[type] ?? "bg-inset text-ink-2";
}

function formatDateTime(raw: string | null | undefined): string {
  if (!raw) return "";
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString("es", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function projectQueryParam(selectedProject: string): string {
  if (selectedProject === ALL_PROJECTS) return "";
  return `project=${encodeURIComponent(selectedProject)}`;
}

function buildHeatmapDays(activity: EngramActivityDay[]): Array<{ day: string; count: number; level: number }> {
  const counts = new Map<string, number>();
  let max = 0;
  for (const item of activity) {
    counts.set(item.day, item.count);
    if (item.count > max) max = item.count;
  }
  const days: Array<{ day: string; count: number; level: number }> = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = 118; i >= 0; i -= 1) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const count = counts.get(iso) ?? 0;
    const level =
      count === 0 ? 0 : max <= 1 ? 4 : Math.min(4, Math.max(1, Math.ceil((count / max) * 4)));
    days.push({ day: iso, count, level });
  }
  return days;
}

const HEATMAP_LEVEL_CLASS = [
  "bg-inset",
  "bg-accent/25",
  "bg-accent/50",
  "bg-accent/75",
  "bg-accent"
];

function computeGraphLayout(nodes: EngramGraphNode[]): Map<number, { x: number; y: number }> {
  const positions = new Map<number, { x: number; y: number }>();
  if (nodes.length === 0) return positions;
  const cx = 420;
  const cy = 240;
  const groups = new Map<string, EngramGraphNode[]>();
  for (const node of nodes) {
    const key = node.project || "(sin proyecto)";
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(node);
  }
  const groupList = Array.from(groups.values());
  const totalGroups = groupList.length;
  groupList.forEach((group, gIdx) => {
    const groupAngle = (gIdx / Math.max(1, totalGroups)) * Math.PI * 2;
    const clusterRadius = totalGroups === 1 ? 0 : 120;
    const gx = cx + Math.cos(groupAngle) * clusterRadius;
    const gy = cy + Math.sin(groupAngle) * clusterRadius;
    const ringRadius = totalGroups === 1 ? Math.min(185, 60 + group.length * 2.5) : Math.min(95, 28 + group.length * 2);
    group.forEach((node, idx) => {
      const a = (idx / Math.max(1, group.length)) * Math.PI * 2 + gIdx * 0.4;
      const r = group.length === 1 ? 0 : ringRadius * (0.55 + 0.45 * ((idx % 3) / 2));
      positions.set(node.id, {
        x: gx + Math.cos(a) * r,
        y: gy + Math.sin(a) * r
      });
    });
  });
  return positions;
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
  const [selectedProject, setSelectedProject] = useState<string>(ALL_PROJECTS);
  const [tab, setTab] = useState<EngramTab>("memories");
  const [refreshTick, setRefreshTick] = useState(0);

  const [stats, setStats] = useState<EngramStats | null>(null);
  const [obsPage, setObsPage] = useState<EngramObservationsPage | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [searchDraft, setSearchDraft] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedObsId, setSelectedObsId] = useState<number | null>(null);
  const [detail, setDetail] = useState<EngramObservationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);

  const [sessions, setSessions] = useState<EngramSessionRecord[] | null>(null);
  const [graph, setGraph] = useState<EngramGraphData | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearchQuery(searchDraft.trim()), 200);
    return () => clearTimeout(t);
  }, [searchDraft]);

  const fetchJson = useCallback(
    async <T,>(url: string): Promise<{ ok: true; data: T } | { ok: false; status: number; body: Record<string, unknown> }> => {
      const response = await fetch(url, {
        headers: authHeaders(token),
        cache: "no-store"
      });
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        return { ok: false, status: response.status, body };
      }
      return { ok: true, data: body as T };
    },
    [token]
  );

  // Load meta (projects & DB availability)
  useEffect(() => {
    let cancelled = false;
    setLoadState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    void (async () => {
      try {
        const res = await fetchJson<EngramMeta>("./engram/meta");
        if (cancelled) return;
        if (!res.ok) {
          if (res.status === 503 && res.body.error === "db_missing") {
            setLoadState({
              kind: "unavailable",
              message: "No se encontró ninguna base de datos de Engram en esta máquina.",
              dbPath: typeof res.body.dbPath === "string" ? res.body.dbPath : undefined
            });
            return;
          }
          setLoadState({
            kind: "error",
            message: typeof res.body.message === "string" ? res.body.message : `Error HTTP ${res.status}`
          });
          return;
        }
        setLoadState({ kind: "ready", meta: res.data });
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

  // Load active tab data
  useEffect(() => {
    if (loadState.kind !== "ready") return;
    let cancelled = false;
    const pq = projectQueryParam(selectedProject);

    void (async () => {
      switch (tab) {
        case "overview": {
          const res = await fetchJson<EngramStats>(`./engram/stats${pq ? `?${pq}` : ""}`);
          if (!cancelled && res.ok) setStats(res.data);
          break;
        }
        case "memories": {
          const params = new URLSearchParams();
          if (selectedProject !== ALL_PROJECTS) params.set("project", selectedProject);
          if (typeFilter) params.set("type", typeFilter);
          if (searchQuery) params.set("q", searchQuery);
          const qs = params.toString();
          const res = await fetchJson<EngramObservationsPage>(`./engram/observations${qs ? `?${qs}` : ""}`);
          if (!cancelled && res.ok) {
            setObsPage(res.data);
            setSelectedObsId((prev) => {
              if (prev !== null && res.data.items.some((item) => item.id === prev)) return prev;
              return res.data.items[0]?.id ?? null;
            });
          }
          break;
        }
        case "sessions": {
          const res = await fetchJson<EngramSessionRecord[]>(`./engram/sessions${pq ? `?${pq}` : ""}`);
          if (!cancelled && res.ok) setSessions(res.data);
          break;
        }
        case "graph": {
          const res = await fetchJson<EngramGraphData>(`./engram/graph${pq ? `?${pq}` : ""}`);
          if (!cancelled && res.ok) setGraph(res.data);
          break;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loadState.kind, tab, selectedProject, typeFilter, searchQuery, refreshTick, fetchJson]);

  // Load selected observation detail
  useEffect(() => {
    if (loadState.kind !== "ready" || tab !== "memories" || selectedObsId === null) {
      if (selectedObsId === null) setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setVersionsOpen(false);
    void (async () => {
      const res = await fetchJson<EngramObservationDetail>(`./engram/observations/${selectedObsId}`);
      if (!cancelled) {
        setDetail(res.ok ? res.data : null);
        setDetailLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadState.kind, tab, selectedObsId, refreshTick, fetchJson]);

  const openMemoryById = (id: number) => {
    setTab("memories");
    setSelectedObsId(id);
  };

  const heatmapDays = useMemo(() => buildHeatmapDays(stats?.activity ?? []), [stats?.activity]);
  const graphPositions = useMemo(() => computeGraphLayout(graph?.nodes ?? []), [graph?.nodes]);
  const hoveredNode = useMemo(
    () => (hoveredNodeId !== null ? graph?.nodes.find((n) => n.id === hoveredNodeId) ?? null : null),
    [graph?.nodes, hoveredNodeId]
  );

  const tabs: Array<{ id: EngramTab; label: string }> = [
    { id: "overview", label: "Resumen" },
    { id: "memories", label: "Memorias" },
    { id: "sessions", label: "Sesiones" },
    { id: "graph", label: "Grafo" }
  ];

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
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink">Memoria Engram</h1>
            {loadState.kind === "ready" && (
              <p className="truncate text-[12px] text-ink-3">
                {loadState.meta.total.toLocaleString("es")} memorias · {loadState.meta.projects.length} proyectos
              </p>
            )}
          </div>
          <ThemeToggle />
        </header>
      )}

      {loadState.kind === "loading" && (
        <div className="flex flex-1 items-center justify-center p-8 text-[13.5px] text-ink-3">
          Cargando memorias de Engram…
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
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <p className="text-[14px] font-medium text-red">{loadState.message}</p>
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            className="btn-spring mt-2 rounded-[8px] border border-line bg-surface px-3 py-1.5 text-[13px] text-ink hover:bg-hover"
          >
            Reintentar
          </button>
        </div>
      )}

      {loadState.kind === "ready" && (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface/60 px-4 py-2.5">
            <select
              aria-label="Filtrar por proyecto"
              value={selectedProject}
              onChange={(event) => {
                setSelectedProject(event.target.value);
                setTypeFilter("");
              }}
              className="h-8 max-w-[16rem] rounded-[8px] border border-line bg-surface px-2.5 text-[13px] text-ink outline-none focus:border-accent"
            >
              <option value={ALL_PROJECTS}>
                Todos los proyectos ({loadState.meta.total.toLocaleString("es")})
              </option>
              {loadState.meta.projects.map((entry) => (
                <option key={entry.project || "__empty__"} value={entry.project}>
                  {entry.project || "(sin proyecto)"} ({entry.count.toLocaleString("es")})
                </option>
              ))}
            </select>

            <div role="tablist" aria-label="Vistas de Engram" className="flex items-center gap-1 rounded-[9px] bg-inset p-0.5">
              {tabs.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(item.id)}
                    className={`btn-spring rounded-[7px] px-2.5 py-1 text-[12.5px] font-medium transition-colors ${
                      active ? "bg-surface text-ink shadow-xs" : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="ml-auto flex items-center gap-2 text-[12px] text-ink-3">
              <span className="hidden sm:inline">
                {formatBytes(loadState.meta.size)} · solo lectura
              </span>
              <button
                type="button"
                onClick={() => setRefreshTick((n) => n + 1)}
                aria-label="Actualizar memorias"
                title="Actualizar"
                className="btn-spring inline-flex h-8 items-center gap-1 rounded-[8px] border border-line bg-surface px-2.5 text-[12.5px] text-ink-2 hover:bg-hover hover:text-ink"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
                <span className="hidden sm:inline">Actualizar</span>
              </button>
            </div>
          </div>

          {(() => {
            switch (tab) {
              case "overview":
                return (
                  <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                    {!stats ? (
                      <p className="text-[13px] text-ink-3">Cargando resumen…</p>
                    ) : (
                      <div className="mx-auto flex max-w-5xl flex-col gap-5">
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                          <div className="rounded-[12px] border border-line bg-surface p-3">
                            <p className="text-[11.5px] text-ink-3">Memorias</p>
                            <p className="mt-1 text-[22px] font-semibold tabular-nums text-ink">
                              {stats.memories.toLocaleString("es")}
                            </p>
                            <p className="text-[11.5px] text-ink-3">+{stats.weekMemories} en 7d</p>
                          </div>
                          <div className="rounded-[12px] border border-line bg-surface p-3">
                            <p className="text-[11.5px] text-ink-3">Sesiones</p>
                            <p className="mt-1 text-[22px] font-semibold tabular-nums text-ink">
                              {stats.sessions.toLocaleString("es")}
                            </p>
                            <p className="text-[11.5px] text-ink-3">+{stats.weekSessions} en 7d</p>
                          </div>
                          <div className="rounded-[12px] border border-line bg-surface p-3">
                            <p className="text-[11.5px] text-ink-3">Fijadas</p>
                            <p className="mt-1 text-[22px] font-semibold tabular-nums text-ink">
                              {stats.pinned.toLocaleString("es")}
                            </p>
                          </div>
                          <div className="rounded-[12px] border border-line bg-surface p-3">
                            <p className="text-[11.5px] text-ink-3">Revisiones</p>
                            <p className="mt-1 text-[22px] font-semibold tabular-nums text-ink">
                              {stats.revisions.toLocaleString("es")}
                            </p>
                          </div>
                          <div className="rounded-[12px] border border-line bg-surface p-3">
                            <p className="text-[11.5px] text-ink-3">Prompts</p>
                            <p className="mt-1 text-[22px] font-semibold tabular-nums text-ink">
                              {stats.prompts.toLocaleString("es")}
                            </p>
                          </div>
                        </div>

                        <div className="rounded-[12px] border border-line bg-surface p-4">
                          <div className="mb-3 flex items-center justify-between">
                            <h2 className="text-[13.5px] font-semibold text-ink">Actividad (últimos 119 días)</h2>
                            <span className="text-[11.5px] text-ink-3">
                              {stats.activity.reduce((acc, a) => acc + a.count, 0).toLocaleString("es")} guardadas
                            </span>
                          </div>
                          <div className="grid grid-flow-col grid-rows-7 gap-1 overflow-x-auto pb-1">
                            {heatmapDays.map((cell) => (
                              <span
                                key={cell.day}
                                title={`${cell.day}: ${cell.count} memorias`}
                                className={`block size-3 rounded-[3px] ${HEATMAP_LEVEL_CLASS[cell.level] ?? "bg-inset"}`}
                              />
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          <div className="rounded-[12px] border border-line bg-surface p-4">
                            <h2 className="mb-3 text-[13.5px] font-semibold text-ink">Por tipo</h2>
                            <div className="flex flex-col gap-2">
                              {stats.byType.map((entry) => {
                                const maxCount = stats.byType[0]?.count || 1;
                                const pct = Math.max(4, Math.round((entry.count / maxCount) * 100));
                                return (
                                  <button
                                    key={entry.type}
                                    type="button"
                                    onClick={() => {
                                      setTypeFilter(entry.type);
                                      setTab("memories");
                                    }}
                                    className="group flex items-center gap-2.5 text-left"
                                  >
                                    <span className="w-28 shrink-0 truncate text-[12.5px] text-ink-2 group-hover:text-ink">
                                      {entry.type}
                                    </span>
                                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-inset">
                                      <span
                                        className="block h-full rounded-full bg-accent/70 transition-all group-hover:bg-accent"
                                        style={{ width: `${pct}%` }}
                                      />
                                    </span>
                                    <span className="w-12 shrink-0 text-right text-[12px] tabular-nums text-ink-3">
                                      {entry.count.toLocaleString("es")}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="rounded-[12px] border border-line bg-surface p-4">
                            <h2 className="mb-3 text-[13.5px] font-semibold text-ink">Recientes</h2>
                            <div className="flex flex-col gap-1.5">
                              {stats.recent.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => openMemoryById(item.id)}
                                  className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-left hover:bg-hover"
                                >
                                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${typeTone(item.type)}`}>
                                    {item.type}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{item.title}</span>
                                  <span className="shrink-0 text-[11px] text-ink-3">{formatDateTime(item.createdAt)}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {stats.lastSession && (
                          <div className="rounded-[12px] border border-line bg-surface p-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <h2 className="text-[13.5px] font-semibold text-ink">Última sesión</h2>
                              <span className="rounded bg-inset px-1.5 py-0.5 text-[11.5px] text-ink-2">
                                {stats.lastSession.project || "(sin proyecto)"}
                              </span>
                              <span className="text-[12px] text-ink-3">
                                {formatDateTime(stats.lastSession.startedAt)} · {stats.lastSession.saved} memorias
                              </span>
                            </div>
                            {stats.lastSession.summary && (
                              <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-2">
                                {stats.lastSession.summary}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );

              case "memories":
                return (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
                      <input
                        type="search"
                        value={searchDraft}
                        onChange={(event) => setSearchDraft(event.target.value)}
                        placeholder="Buscar memorias por título, contenido o tema…"
                        aria-label="Buscar memorias"
                        className="h-8 min-w-[14rem] flex-1 rounded-[8px] border border-line bg-surface px-3 text-[13px] text-ink placeholder:text-ink-3 outline-none focus:border-accent"
                      />
                      {obsPage && (
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setTypeFilter("")}
                            className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${
                              typeFilter === ""
                                ? "bg-accent text-white"
                                : "border border-line bg-surface text-ink-2 hover:bg-hover"
                            }`}
                          >
                            Todas ({obsPage.total.toLocaleString("es")})
                          </button>
                          {obsPage.types.slice(0, 8).map((t) => (
                            <button
                              key={t.type}
                              type="button"
                              onClick={() => setTypeFilter((cur) => (cur === t.type ? "" : t.type))}
                              className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${
                                typeFilter === t.type
                                  ? "bg-accent text-white"
                                  : "border border-line bg-surface text-ink-2 hover:bg-hover"
                              }`}
                            >
                              {t.type} ({t.count})
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,24rem)_1fr]">
                      <div className="min-h-0 overflow-y-auto border-b border-line p-3 lg:border-b-0 lg:border-r">
                        {!obsPage ? (
                          <p className="p-3 text-[13px] text-ink-3">Cargando memorias…</p>
                        ) : obsPage.items.length === 0 ? (
                          <p className="p-3 text-[13px] text-ink-3">Sin memorias para este filtro.</p>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            {obsPage.items.map((item) => {
                              const active = item.id === selectedObsId;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => setSelectedObsId(item.id)}
                                  className={`flex flex-col gap-1 rounded-[10px] border p-2.5 text-left transition-colors ${
                                    active
                                      ? "border-accent/50 bg-accent-tint/50"
                                      : "border-transparent bg-surface hover:border-line hover:bg-hover/60"
                                  }`}
                                >
                                  <div className="flex items-center gap-1.5">
                                    <span className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${typeTone(item.type)}`}>
                                      {item.type}
                                    </span>
                                    {item.pinned && (
                                      <span className="rounded bg-amber/20 px-1.5 py-0.5 text-[10.5px] font-medium text-ink">
                                        Fijada
                                      </span>
                                    )}
                                    {item.revisionCount > 1 && (
                                      <span className="text-[10.5px] tabular-nums text-ink-3">v{item.revisionCount}</span>
                                    )}
                                    <span className="ml-auto shrink-0 text-[11px] text-ink-3">
                                      {formatDateTime(item.createdAt)}
                                    </span>
                                  </div>
                                  <p className="line-clamp-2 text-[13.5px] font-medium leading-snug text-ink">
                                    {item.title}
                                  </p>
                                  <p className="line-clamp-2 text-[12px] leading-relaxed text-ink-3">
                                    {item.excerpt}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] text-ink-3">
                                    {item.project && <span>{item.project}</span>}
                                    {item.topicKey && (
                                      <span className="truncate font-mono text-[10.5px] opacity-80">
                                        · {item.topicKey}
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
                        {detailLoading ? (
                          <p className="text-[13px] text-ink-3">Cargando detalle…</p>
                        ) : !detail ? (
                          <p className="text-[13px] text-ink-3">Selecciona una memoria para ver su contenido.</p>
                        ) : (
                          <article className="mx-auto flex max-w-3xl flex-col gap-4">
                            <header className="flex flex-col gap-2 border-b border-line pb-3">
                              <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                                <span className={`rounded px-2 py-0.5 font-medium ${typeTone(detail.obs.type)}`}>
                                  {detail.obs.type}
                                </span>
                                {detail.obs.project && (
                                  <span className="rounded bg-inset px-2 py-0.5 text-ink-2">{detail.obs.project}</span>
                                )}
                                <span className="rounded bg-inset px-2 py-0.5 text-ink-3">{detail.obs.scope}</span>
                                {detail.obs.pinned && (
                                  <span className="rounded bg-amber/20 px-2 py-0.5 font-medium text-ink">Fijada</span>
                                )}
                                <span className="ml-auto text-ink-3">
                                  #{detail.obs.id} · v{detail.obs.revisionCount} · {formatDateTime(detail.obs.updatedAt)}
                                </span>
                              </div>
                              <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-ink">
                                {detail.obs.title}
                              </h2>
                              {detail.obs.topicKey && (
                                <p className="font-mono text-[12px] text-ink-3">topic_key: {detail.obs.topicKey}</p>
                              )}
                            </header>

                            <div
                              className="prose-chat text-[14px] leading-relaxed text-ink"
                              dangerouslySetInnerHTML={{ __html: renderMarkdown(detail.obs.content) }}
                            />

                            {detail.versions.length > 0 && (
                              <div className="rounded-[10px] border border-line bg-surface">
                                <button
                                  type="button"
                                  onClick={() => setVersionsOpen((o) => !o)}
                                  className="flex w-full items-center justify-between px-3 py-2 text-[12.5px] font-medium text-ink-2 hover:text-ink"
                                >
                                  <span>Historial de versiones ({detail.versions.length})</span>
                                  <span>{versionsOpen ? "Ocultar" : "Mostrar"}</span>
                                </button>
                                {versionsOpen && (
                                  <div className="flex flex-col gap-3 border-t border-line p-3">
                                    {detail.versions.map((ver) => (
                                      <div key={ver.version} className="rounded-[8px] bg-inset/60 p-2.5">
                                        <div className="mb-1 flex items-center justify-between text-[11.5px] text-ink-3">
                                          <span className="font-medium text-ink-2">
                                            v{ver.version}{ver.title ? ` — ${ver.title}` : ""}
                                          </span>
                                          <span>{formatDateTime(ver.createdAt)}</span>
                                        </div>
                                        <pre className="whitespace-pre-wrap break-words font-mono text-[12px] text-ink-2">
                                          {ver.content}
                                        </pre>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}

                            {(detail.relations.length > 0 ||
                              detail.sameTopic.length > 0 ||
                              detail.sameSession.length > 0) && (
                              <div className="flex flex-col gap-3 border-t border-line pt-3">
                                {detail.relations.length > 0 && (
                                  <div>
                                    <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-ink-3">
                                      Relaciones
                                    </h3>
                                    <div className="flex flex-wrap gap-1.5">
                                      {detail.relations.map((rel) => (
                                        <button
                                          key={`rel-${rel.id}`}
                                          type="button"
                                          onClick={() => openMemoryById(rel.id)}
                                          className="rounded-[8px] border border-line bg-surface px-2.5 py-1 text-left text-[12px] text-ink hover:bg-hover"
                                        >
                                          <span className="mr-1.5 text-ink-3">{rel.relation}:</span>
                                          {rel.title}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {detail.sameTopic.length > 0 && (
                                  <div>
                                    <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-ink-3">
                                      Mismo tema
                                    </h3>
                                    <div className="flex flex-wrap gap-1.5">
                                      {detail.sameTopic.map((item) => (
                                        <button
                                          key={`topic-${item.id}`}
                                          type="button"
                                          onClick={() => openMemoryById(item.id)}
                                          className="rounded-[8px] border border-line bg-surface px-2.5 py-1 text-left text-[12px] text-ink hover:bg-hover"
                                        >
                                          {item.title}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {detail.sameSession.length > 0 && (
                                  <div>
                                    <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-ink-3">
                                      Misma sesión
                                    </h3>
                                    <div className="flex flex-wrap gap-1.5">
                                      {detail.sameSession.map((item) => (
                                        <button
                                          key={`sess-${item.id}`}
                                          type="button"
                                          onClick={() => openMemoryById(item.id)}
                                          className="rounded-[8px] border border-line bg-surface px-2.5 py-1 text-left text-[12px] text-ink hover:bg-hover"
                                        >
                                          {item.title}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </article>
                        )}
                      </div>
                    </div>
                  </div>
                );

              case "sessions":
                return (
                  <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                    {!sessions ? (
                      <p className="text-[13px] text-ink-3">Cargando sesiones…</p>
                    ) : sessions.length === 0 ? (
                      <p className="text-[13px] text-ink-3">Sin sesiones registradas para este proyecto.</p>
                    ) : (
                      <div className="mx-auto flex max-w-4xl flex-col gap-3">
                        {sessions.map((sess) => (
                          <div key={sess.id} className="rounded-[12px] border border-line bg-surface p-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-inset px-2 py-0.5 text-[12px] font-medium text-ink">
                                {sess.project || "(sin proyecto)"}
                              </span>
                              <span className="truncate font-mono text-[11.5px] text-ink-3">{sess.directory}</span>
                              <span className="ml-auto text-[11.5px] text-ink-3">
                                {formatDateTime(sess.startedAt)}
                              </span>
                            </div>
                            {sess.summary && (
                              <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-2">
                                {sess.summary}
                              </p>
                            )}
                            {sess.prompts.length > 0 && (
                              <div className="mt-2.5 flex flex-col gap-1">
                                <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">
                                  Prompts ({sess.prompts.length})
                                </p>
                                {sess.prompts.slice(0, 3).map((p, idx) => (
                                  <p key={idx} className="line-clamp-2 rounded bg-inset/60 px-2.5 py-1 text-[12px] text-ink-2">
                                    {p.content}
                                  </p>
                                ))}
                              </div>
                            )}
                            {sess.observations.length > 0 && (
                              <div className="mt-2.5 flex flex-wrap gap-1.5">
                                {sess.observations.map((obs) => (
                                  <button
                                    key={obs.id}
                                    type="button"
                                    onClick={() => openMemoryById(obs.id)}
                                    className="rounded-[7px] border border-line bg-canvas px-2 py-0.5 text-[12px] text-ink hover:bg-hover"
                                  >
                                    <span className="mr-1 text-ink-3">[{obs.type}]</span>
                                    {obs.title}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );

              case "graph":
                return (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4 sm:p-6">
                    {!graph ? (
                      <p className="text-[13px] text-ink-3">Cargando grafo…</p>
                    ) : graph.nodes.length === 0 ? (
                      <p className="text-[13px] text-ink-3">Sin memorias para graficar.</p>
                    ) : (
                      <div className="flex min-h-0 flex-1 flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-3">
                          <span>
                            {graph.nodes.length} nodos · {graph.edges.length} conexiones
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="inline-block h-0.5 w-3 bg-accent" /> relación
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="inline-block h-0.5 w-3 bg-ink-2" /> mismo tema
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="inline-block h-0.5 w-3 bg-line" /> misma sesión
                          </span>
                          {hoveredNode && (
                            <span className="ml-auto truncate font-medium text-ink">
                              [{hoveredNode.type}] {hoveredNode.title}
                            </span>
                          )}
                        </div>
                        <div className="min-h-0 flex-1 overflow-hidden rounded-[12px] border border-line bg-surface">
                          <svg
                            viewBox="0 0 840 480"
                            className="h-full w-full"
                            role="img"
                            aria-label="Grafo de memorias Engram"
                          >
                            {graph.edges.map((edge, idx) => {
                              const pa = graphPositions.get(edge.a);
                              const pb = graphPositions.get(edge.b);
                              if (!pa || !pb) return null;
                              const stroke =
                                edge.kind === "relation"
                                  ? "var(--accent)"
                                  : edge.kind === "topic"
                                    ? "var(--ink-2)"
                                    : "var(--line)";
                              return (
                                <line
                                  key={idx}
                                  x1={pa.x}
                                  y1={pa.y}
                                  x2={pb.x}
                                  y2={pb.y}
                                  stroke={stroke}
                                  strokeOpacity={edge.kind === "session" ? 0.55 : 0.8}
                                  strokeWidth={edge.kind === "relation" ? 1.8 : 1.1}
                                />
                              );
                            })}
                            {graph.nodes.map((node) => {
                              const pos = graphPositions.get(node.id);
                              if (!pos) return null;
                              const isHovered = hoveredNodeId === node.id;
                              return (
                                <g
                                  key={node.id}
                                  transform={`translate(${pos.x}, ${pos.y})`}
                                  className="cursor-pointer"
                                  onMouseEnter={() => setHoveredNodeId(node.id)}
                                  onMouseLeave={() => setHoveredNodeId(null)}
                                  onClick={() => openMemoryById(node.id)}
                                >
                                  <circle
                                    r={isHovered ? 7.5 : 5}
                                    fill={isHovered ? "var(--accent)" : "var(--ink)"}
                                    fillOpacity={isHovered ? 1 : 0.78}
                                  >
                                    <title>{`[${node.type}] ${node.title}`}</title>
                                  </circle>
                                </g>
                              );
                            })}
                          </svg>
                        </div>
                      </div>
                    )}
                  </div>
                );
            }
          })()}
        </>
      )}
    </section>
  );
}
