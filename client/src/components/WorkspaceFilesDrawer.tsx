"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import CodeBlock from "./CodeBlock";
import FileTypeIcon, { type FileIconTone } from "./FileTypeIcon";
import InlineAlert from "./primitives/InlineAlert";
import { authHeaders } from "../lib/auth-headers";
import { useScrollLock } from "../lib/use-scroll-lock";
import { useExitAnimation } from "../lib/use-exit-animation";
import { readCallFailure, type Workspace } from "../lib/workspaces";
import {
  buildWorkspaceFileTree,
  collectFolderPaths,
  describeWorkspaceFileStatus,
  filterWorkspaceFiles,
  normalizeWorkspaceFiles,
  summarizeWorkspaceFiles,
  type WorkspaceFileEntry,
  type WorkspaceFileTreeNode
} from "../lib/workspace-files";

type FilesDrawerState =
  | { kind: "loading" }
  | { kind: "ready"; files: WorkspaceFileEntry[]; refreshing: boolean; refreshError: string | null }
  | { kind: "error"; message: string };

type OpenFileState =
  | { kind: "loading"; path: string }
  | { kind: "ready"; path: string; content: string; language: string; sizeBytes: number; truncated: boolean }
  | { kind: "deleted"; path: string }
  | { kind: "error"; path: string; message: string };

const MAX_RENDERED_LINES = 2000;

const STATUS_BADGE_CLASS: Record<string, string> = {
  M: "bg-orange-tint text-orange",
  A: "bg-green-tint text-green",
  D: "bg-red-tint text-red",
  R: "bg-accent-tint text-accent-ink",
  C: "bg-accent-tint text-accent-ink",
  T: "bg-orange-tint text-orange",
  U: "bg-red text-white",
  "?": "bg-field text-ink-3"
};

const STATUS_NAME_CLASS: Record<string, string> = {
  M: "text-orange",
  A: "text-green",
  D: "text-red",
  U: "text-red"
};

const TONE_DOT_CLASS: Record<string, string> = {
  conflict: "bg-red",
  modified: "bg-orange",
  untracked: "bg-green",
  staged: "bg-accent"
};

const TONE_NAME_CLASS: Record<string, string> = {
  conflict: "text-red",
  modified: "text-orange",
  untracked: "text-green",
  staged: "text-ink"
};

const TONE_ICON: Record<string, FileIconTone> = {
  conflict: "red",
  modified: "orange",
  untracked: "green",
  staged: "accent"
};

function statusBadge(code: string, key: string) {
  return (
    <span
      key={key}
      className={`inline-flex w-5 shrink-0 items-center justify-center rounded-[3px] py-0.5 font-mono text-[10px] font-semibold ${STATUS_BADGE_CLASS[code] ?? "bg-field text-ink-3"}`}
    >
      {code}
    </span>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Drawer deslizante desde la derecha con el explorador de archivos del
 * workspace (indicadores git estilo VS Code) y un visor de solo lectura con
 * números de línea y resaltado mediante el `CodeBlock` existente.
 */
export default function WorkspaceFilesDrawer({
  workspace,
  token,
  onClose
}: {
  workspace: Workspace;
  token: string;
  onClose: () => void;
}) {
  const [state, setState] = useState<FilesDrawerState>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [openFile, setOpenFile] = useState<OpenFileState | null>(null);
  const [loadedStubs, setLoadedStubs] = useState<Set<string>>(new Set());

  const tokenRef = useRef(token);
  tokenRef.current = token;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const panelRef = useRef<HTMLElement | null>(null);
  const listRequestRef = useRef(0);
  const fileRequestRef = useRef(0);

  useScrollLock(true);
  const { closing, requestClose } = useExitAnimation(onClose);

  const fetchFiles = useCallback(async (mode: "initial" | "refresh") => {
    const reqId = ++listRequestRef.current;
    const currentWs = workspaceRef.current;
    if (mode === "initial") {
      setState({ kind: "loading" });
    } else {
      setState((prev) =>
        prev.kind === "ready" ? { ...prev, refreshing: true, refreshError: null } : { kind: "loading" }
      );
    }
    try {
      const response = await fetch(`./workspaces/${encodeURIComponent(currentWs.id)}/files`, {
        headers: authHeaders(tokenRef.current),
        cache: "no-store"
      });
      if (reqId !== listRequestRef.current) return;
      if (!response.ok) {
        const message = await readCallFailure(response, "no se pudo listar los archivos del workspace");
        setState((prev) =>
          mode === "refresh" && prev.kind === "ready"
            ? { ...prev, refreshing: false, refreshError: message }
            : { kind: "error", message }
        );
        return;
      }
      const body = (await response.json()) as { files?: unknown };
      if (reqId !== listRequestRef.current) return;
      setState({ kind: "ready", files: normalizeWorkspaceFiles(body?.files), refreshing: false, refreshError: null });
    } catch {
      if (reqId !== listRequestRef.current) return;
      const message = "sin conexión — no se pudieron listar los archivos del workspace";
      setState((prev) =>
        mode === "refresh" && prev.kind === "ready"
          ? { ...prev, refreshing: false, refreshError: message }
          : { kind: "error", message }
      );
    }
  }, []);

  const openWorkspaceFile = useCallback(async (path: string, entryStatus?: string | null) => {
    const reqId = ++fileRequestRef.current;
    const currentWs = workspaceRef.current;
    setOpenFile({ kind: "loading", path });
    try {
      const url = `./workspaces/${encodeURIComponent(currentWs.id)}/file?path=${encodeURIComponent(path)}`;
      const response = await fetch(url, { headers: authHeaders(tokenRef.current), cache: "no-store" });
      if (reqId !== fileRequestRef.current) return;
      if (!response.ok) {
        if (response.status === 404 && entryStatus === "D") {
          if (reqId !== fileRequestRef.current) return;
          setOpenFile({ kind: "deleted", path });
          return;
        }
        const message = await readCallFailure(response, "no se pudo abrir el archivo");
        if (reqId !== fileRequestRef.current) return;
        setOpenFile({ kind: "error", path, message });
        return;
      }
      const body = (await response.json()) as {
        path?: unknown;
        content?: unknown;
        language?: unknown;
        sizeBytes?: unknown;
      };
      if (reqId !== fileRequestRef.current) return;
      const content = typeof body.content === "string" ? body.content : "";
      const allLines = content.replace(/\r\n/g, "\n").split("\n");
      setOpenFile({
        kind: "ready",
        path: typeof body.path === "string" ? body.path : path,
        content,
        language: typeof body.language === "string" ? body.language : "Texto",
        sizeBytes: typeof body.sizeBytes === "number" ? body.sizeBytes : content.length,
        truncated: allLines.length > MAX_RENDERED_LINES
      });
    } catch {
      if (reqId !== fileRequestRef.current) return;
      setOpenFile({ kind: "error", path, message: "sin conexión — no se pudo abrir el archivo" });
    }
  }, []);

  useEffect(() => {
    fileRequestRef.current++;
    setQuery("");
    setOnlyChanged(false);
    setCollapsed(new Set());
    setLoadedStubs(new Set());
    setOpenFile(null);
    void fetchFiles("initial");
  }, [workspace.id, fetchFiles]);

  useEffect(() => {
    panelRef.current?.focus();
  }, [workspace.id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        const narrow =
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(max-width: 39.99rem)").matches;
        if (openFile && narrow) {
          fileRequestRef.current++;
          setOpenFile(null);
        } else {
          requestClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openFile, requestClose]);

  const files = state.kind === "ready" ? state.files : null;
  const summary = useMemo(() => (files ? summarizeWorkspaceFiles(files) : null), [files]);
  const visibleFiles = useMemo(
    () => (files ? filterWorkspaceFiles(files, query, onlyChanged) : []),
    [files, query, onlyChanged]
  );
  const tree = useMemo(() => buildWorkspaceFileTree(visibleFiles), [visibleFiles]);
  const isRefreshing = state.kind === "ready" && state.refreshing;

  const loadStubChildren = useCallback(
    async (prefix: string) => {
      if (loadedStubs.has(prefix)) return;
      setLoadedStubs((prev) => new Set(prev).add(prefix));
      try {
        const response = await fetch(
          `./workspaces/${encodeURIComponent(workspaceRef.current.id)}/files?prefix=${encodeURIComponent(prefix)}`,
          { headers: authHeaders(tokenRef.current), cache: "no-store" }
        );
        if (!response.ok) return;
        const body = (await response.json()) as { files?: unknown };
        const loaded = normalizeWorkspaceFiles(body?.files);
        setState((prev) => {
          if (prev.kind !== "ready") return prev;
          const byPath = new Map(prev.files.map((f) => [f.path, f]));
          for (const f of loaded) byPath.set(f.path, f);
          return { ...prev, files: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)) };
        });
      } catch {
        // La carpeta stub queda expandible para reintentar al volver a tocarla.
        setLoadedStubs((prev) => {
          const next = new Set(prev);
          next.delete(prefix);
          return next;
        });
      }
    },
    [loadedStubs]
  );

  const toggleFolder = useCallback(
    (path: string, isStub: boolean) => {
      const expanding = collapsed.has(path);
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
      if (expanding && isStub) void loadStubChildren(path);
    },
    [collapsed, loadStubChildren]
  );

  const fullTree = useMemo(() => (files ? buildWorkspaceFileTree(files) : []), [files]);
  const filtering = query.trim() !== "" || onlyChanged;
  useEffect(() => {
    if (files) {
      const all = collectFolderPaths(fullTree);
      let saved: string[] | null = null;
      try {
        const raw = localStorage.getItem(`piFilesExpanded:${workspace.id}`);
        if (raw) saved = JSON.parse(raw) as string[];
      } catch {
        saved = null;
      }
      setCollapsed(new Set(saved ? all.filter((path) => !saved.includes(path)) : all));
    }
    // Solo al cambiar el workspace/archivos; el filtro expande temporalmente.
  }, [workspace.id, files]);

  useEffect(() => {
    if (!files) return;
    try {
      const expanded = collectFolderPaths(fullTree).filter((path) => !collapsed.has(path));
      localStorage.setItem(`piFilesExpanded:${workspace.id}`, JSON.stringify(expanded));
    } catch {
      // Sin almacenamiento: el explorador sigue trabajando sin persistencia.
    }
  }, [collapsed, workspace.id]);

  const renderNodes = (nodes: WorkspaceFileTreeNode[], depth: number): React.ReactNode => (
    <ul className="flex flex-col">
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const isCollapsed = collapsed.has(node.path) && !filtering;
          return (
            <li key={node.path}>
              <button
                type="button"
                onClick={() => toggleFolder(node.path, node.entry?.stub === true)}
                aria-expanded={!isCollapsed}
                className="btn-row-spring flex min-h-8 w-full items-center gap-1 rounded-[3px] py-1 pr-2 text-left text-[13px] text-ink-2 hover:bg-hover"
                style={{ paddingLeft: `${6 + depth * 14}px` }}
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className={`shrink-0 transition-transform duration-150 ${isCollapsed ? "-rotate-90" : ""}`}
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
                <FileTypeIcon path={node.path} kind="folder" tone={node.tone ? (TONE_ICON[node.tone] ?? "ink3") : "ink3"} />
                <span className={`min-w-0 flex-1 truncate font-medium ${node.entry?.stub ? "text-ink-4" : node.tone ? (TONE_NAME_CLASS[node.tone] ?? "text-ink-2") : "text-ink-2"}`}>{node.name}</span>
                {node.tone && <span aria-label="Contiene cambios" title="Contiene archivos con cambios" className={`size-1.5 shrink-0 rounded-full ${TONE_DOT_CLASS[node.tone] ?? "bg-orange"}`} />}
              </button>
              {!isCollapsed && renderNodes(node.children, depth + 1)}
            </li>
          );
        }
        const entry = node.entry;
        const status = entry?.status ?? null;
        const stagedStatus = entry?.stagedStatus ?? null;
        const unstagedStatus = entry?.unstagedStatus ?? null;
        const nameTone =
          entry?.ignored
            ? "text-ink-4"
            : entry?.bucket === "conflicted" || status === "U"
            ? "text-red"
            : entry?.bucket === "untracked" || status === "?"
              ? "text-green"
              : status
                ? (STATUS_NAME_CLASS[status] ?? "text-ink")
                : "text-ink-2";
        return (
          <li key={node.path}>
            <button
              type="button"
              onClick={() => void openWorkspaceFile(node.path, status)}
              title={entry ? `${node.path} — ${describeWorkspaceFileStatus(entry)}` : node.path}
              className={`btn-row-spring flex min-h-8 w-full items-center gap-1.5 rounded-[3px] py-1 pr-2 text-left text-[13px] hover:bg-hover ${openFile?.path === node.path ? "bg-field" : ""}`}
              style={{ paddingLeft: `${6 + depth * 14 + 16}px` }}
            >
              <FileTypeIcon path={node.path} />
              <span className={`min-w-0 flex-1 truncate ${nameTone}`}>{node.name}</span>
              {stagedStatus && unstagedStatus && stagedStatus !== unstagedStatus && (
                <span className="flex shrink-0 items-center gap-1">
                  {statusBadge(stagedStatus, "staged")}
                  {statusBadge(unstagedStatus, "unstaged")}
                </span>
              )}
              {status && !(stagedStatus && unstagedStatus && stagedStatus !== unstagedStatus) && statusBadge(status, "primary")}
            </button>
          </li>
        );
      })}
    </ul>
  );

  const drawer = (
    <div className="fixed inset-0 z-50 flex justify-end" role="presentation">
      <div aria-hidden="true" onClick={requestClose} className={`${closing ? "anim-backdrop-out" : "anim-backdrop-fade"} absolute inset-0 bg-black/30 dark:bg-black/50`} />
      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="files-drawer-title"
        className={`${closing ? "anim-drawer-out" : "anim-drawer-in"} relative z-10 flex h-dvh w-full flex-col border-l border-line bg-canvas text-ink shadow-overlay outline-none transition-[max-width] duration-200 ease-out ${
          openFile ? "max-w-[min(94vw,980px)]" : "max-w-[560px]"
        }`}
      >
        <header className="shrink-0 border-b border-line px-4 pb-3 pt-3.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              {openFile ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      fileRequestRef.current++;
                      setOpenFile(null);
                    }}
                    aria-label="Volver al explorador de archivos"
                    className="btn-spring -ml-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink sm:hidden"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 18l-6-6 6-6" />
                    </svg>
                  </button>
                  <span id="files-drawer-title" className="sr-only">{openFile.path}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-medium text-ink" title={openFile.path}>
                    {openFile.path}
                  </span>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-ink-2">
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                    </svg>
                    <h2 id="files-drawer-title" className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink">
                      {workspace.name}
                    </h2>
                  </div>
                  <p title={workspace.path} className="mt-0.5 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[11.5px] text-ink-3">
                    {workspace.path}
                  </p>
                </>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {openFile && openFile.kind === "ready" && (
                <span className="hidden shrink-0 rounded-[4px] bg-field px-2 py-1 font-mono text-[11px] text-ink-2 sm:inline-block">
                  {openFile.language} · {formatBytes(openFile.sizeBytes)} · solo lectura
                </span>
              )}
              {!openFile && (
                <button
                  type="button"
                  onClick={() => void fetchFiles("refresh")}
                  disabled={state.kind === "loading" || isRefreshing}
                  aria-label="Actualizar lista de archivos"
                  title="Actualizar"
                  className="btn-spring inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-40 sm:min-h-8 sm:min-w-8"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={isRefreshing ? "animate-spin" : undefined}>
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <path d="M21 3v6h-6" />
                  </svg>
                </button>
              )}
              <button
                type="button"
                onClick={requestClose}
                aria-label="Cerrar explorador de archivos"
                title="Cerrar (Esc)"
                className="btn-spring inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink sm:min-h-8 sm:min-w-8"
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {!openFile && summary && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="rounded-[4px] bg-field px-2 py-0.5 font-mono text-[11.5px] tabular-nums text-ink-2">
                {summary.total} archivos
              </span>
              <span className={`rounded-[4px] px-2 py-0.5 font-mono text-[11.5px] tabular-nums ${summary.changed > 0 ? "bg-orange-tint text-orange" : "bg-green-tint text-green"}`}>
                {summary.changed > 0 ? `${summary.changed} con cambios` : "sin cambios"}
              </span>
              {summary.conflicted > 0 && (
                <span className="rounded-[4px] bg-red-tint px-2 py-0.5 font-mono text-[11.5px] tabular-nums text-red">
                  {summary.conflicted} en conflicto
                </span>
              )}
              {summary.untracked > 0 && (
                <span className="rounded-[4px] bg-field px-2 py-0.5 font-mono text-[11.5px] tabular-nums text-ink-3">
                  {summary.untracked} sin seguimiento
                </span>
              )}
            </div>
          )}
        </header>

        {openFile ? (
          <div className="flex min-h-0 flex-1">
            <div className="hidden w-[300px] shrink-0 overflow-y-auto overscroll-contain border-r border-line px-2 py-2 sm:block" aria-label="Explorador de archivos">
              {state.kind === "ready" && renderNodes(tree, 0)}
            </div>
            <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
            {openFile.kind === "loading" && (
              <div role="status" aria-label={`Cargando ${openFile.path}`} className="flex flex-col gap-1.5" aria-hidden="true">
                {[0, 1, 2, 3, 4, 5].map((row) => (
                  <div key={row} className="flex items-center gap-2">
                    <span className="anim-skeleton h-3 w-8 rounded-[3px]" />
                    <span className={`anim-skeleton h-3 rounded-[3px] ${row % 2 === 0 ? "w-3/4" : "w-1/2"}`} />
                  </div>
                ))}
              </div>
            )}
            {openFile.kind === "deleted" && (
              <div className="flex flex-col items-center gap-2 rounded-control border border-line bg-surface px-4 py-8 text-center">
                <span className="inline-flex size-9 items-center justify-center rounded-[4px] bg-red-tint font-mono text-[14px] font-bold text-red">D</span>
                <p className="text-[14px] font-medium text-ink">Archivo eliminado</p>
                <p className="max-w-[36ch] text-[12.5px] text-ink-3">
                  Este archivo ya no existe en el disco (borrado en git). Su contenido no se puede mostrar.
                </p>
              </div>
            )}
            {openFile.kind === "error" && (
              <div className="flex flex-col gap-3">
                <InlineAlert role="alert" message={openFile.message} />
                <div>
                  <button
                    type="button"
                    onClick={() => void openWorkspaceFile(openFile.path)}
                    className="btn-spring inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-[13px] font-medium text-ink hover:bg-hover sm:min-h-9"
                  >
                    Reintentar
                  </button>
                </div>
              </div>
            )}
            {openFile.kind === "ready" && (
              <div className="flex flex-col gap-2">
                <CodeBlock
                  variant="Code"
                  filename={openFile.path.split("/").pop() ?? openFile.path}
                  lines={openFile.content
                    .replace(/\r\n/g, "\n")
                    .split("\n")
                    .slice(0, MAX_RENDERED_LINES)
                    .map((line) => (line.length > 500 ? `${line.slice(0, 500)} …` : line))}
                  code={openFile.content}
                />
                {openFile.truncated && (
                  <p className="text-center text-[12px] text-ink-3">
                    Primeras {MAX_RENDERED_LINES} líneas de {formatBytes(openFile.sizeBytes)}.
                  </p>
                )}
              </div>
            )}
            </div>
          </div>
        ) : (
          <>
            <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2.5">
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filtrar archivos…"
                aria-label="Filtrar archivos"
                className="min-w-0 flex-1 rounded-control border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-ink-3 focus:border-line-strong focus:outline-none"
              />
              <div className="flex shrink-0 overflow-hidden rounded-control border border-line" role="group" aria-label="Filtro de cambios">
                <button
                  type="button"
                  aria-pressed={!onlyChanged}
                  onClick={() => setOnlyChanged(false)}
                  className={`min-h-9 px-2.5 text-[12px] font-medium transition-colors ${!onlyChanged ? "bg-field text-ink" : "bg-canvas text-ink-3 hover:text-ink"}`}
                >
                  Todos
                </button>
                <button
                  type="button"
                  aria-pressed={onlyChanged}
                  onClick={() => setOnlyChanged(true)}
                  className={`min-h-9 px-2.5 text-[12px] font-medium tabular-nums transition-colors ${onlyChanged ? "bg-orange-tint text-orange" : "bg-canvas text-ink-3 hover:text-ink"}`}
                >
                  Cambios{summary && summary.changed > 0 ? ` ${summary.changed}` : ""}
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
              {state.kind === "loading" && (
                <div role="status" aria-label="Cargando archivos del workspace" className="flex flex-col gap-1 px-1" aria-hidden="true">
                  {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
                    <div key={row} className="flex items-center gap-2 py-1" style={{ paddingLeft: `${(row % 3) * 14}px` }}>
                      <span className="anim-skeleton h-3.5 w-3.5 rounded-[3px]" />
                      <span className={`anim-skeleton h-3 rounded-[3px] ${row % 3 === 0 ? "w-24" : row % 3 === 1 ? "w-40" : "w-32"}`} />
                      {row % 3 === 2 && <span className="anim-skeleton ml-auto h-4 w-5 rounded-[3px]" />}
                    </div>
                  ))}
                </div>
              )}

              {state.kind === "error" && (
                <div className="flex flex-col gap-3 px-2 py-2">
                  <InlineAlert role="alert" message={state.message} />
                  <div>
                    <button
                      type="button"
                      onClick={() => void fetchFiles("initial")}
                      className="btn-spring inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-[13px] font-medium text-ink hover:bg-hover sm:min-h-9"
                    >
                      Reintentar
                    </button>
                  </div>
                </div>
              )}

              {state.kind === "ready" && (
                <div className="flex flex-col gap-2">
                  {state.refreshError && (
                    <InlineAlert
                      role="alert"
                      message={state.refreshError}
                      onDismiss={() => setState((prev) => (prev.kind === "ready" ? { ...prev, refreshError: null } : prev))}
                    />
                  )}
                  {visibleFiles.length === 0 ? (
                    <p className="px-2 py-4 text-center text-[13px] text-ink-3">
                      {onlyChanged
                        ? "Ningún archivo con cambios sin commitear."
                        : query.trim()
                          ? `Ningún archivo coincide con «${query.trim()}».`
                          : "Este workspace no tiene archivos listables."}
                    </p>
                  ) : (
                    renderNodes(tree, 0)
                  )}
                </div>
              )}
            </div>
          </>
        )}

        <footer className="flex shrink-0 items-center justify-between border-t border-line bg-surface px-4 py-2 text-[11.5px] text-ink-3">
          <span className="tabular-nums">
            {openFile
              ? openFile.kind === "ready"
                ? `${openFile.language} · solo lectura`
                : "Abriendo archivo…"
              : summary
                ? `${summary.total} archivos · ${summary.changed} con cambios`
                : "Consultando archivos…"}
          </span>
          <span>Solo lectura</span>
        </footer>
      </aside>
    </div>
  );

  return createPortal(drawer, document.body);
}
