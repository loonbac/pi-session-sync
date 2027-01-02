"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import InlineAlert from "./primitives/InlineAlert";
import { authHeaders } from "../lib/auth-headers";
import { useScrollLock } from "../lib/use-scroll-lock";
import { useExitAnimation } from "../lib/use-exit-animation";
import {
  folderLabel,
  foldersUrl,
  isCurrentFolderGit,
  normalizeFolderListing,
  parentFolderPath,
  rememberGitFlags,
  type FolderEntry,
  type FolderListing
} from "../lib/folders";
import {
  normalizeWorkspace,
  readCallFailure,
  type Workspace
} from "../lib/workspaces";

/**
 * Selector de carpetas del host del daemon (S3 de
 * odd/tasks/pi-session-manager.md): navega subdirectorios con `GET ./folders`,
 * marca los repos git y crea el workspace con `POST ./workspaces`.
 */
export default function WorkspacePicker({
  token,
  onClose,
  onCreated
}: {
  token: string;
  onClose: () => void;
  onCreated: (workspace: Workspace) => void;
}) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [knownGitFlags, setKnownGitFlags] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  const tokenRef = useRef(token);
  tokenRef.current = token;
  const listingRef = useRef<FolderListing | null>(null);
  listingRef.current = listing;
  const flagsRef = useRef<Record<string, boolean>>({});
  flagsRef.current = knownGitFlags;

  const load = useCallback(async (path: string | null) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(foldersUrl(path), {
        headers: authHeaders(tokenRef.current),
        cache: "no-store"
      });
      if (!response.ok) {
        setError(await readCallFailure(response, "no se pudieron listar las carpetas"));
        return;
      }
      const next = normalizeFolderListing((await response.json()) as Partial<FolderListing>);
      setListing(next);
      setKnownGitFlags((previous) => rememberGitFlags(previous, next.entries));
    } catch {
      setError("sin conexión — no se pudieron listar las carpetas");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  useScrollLock(true);
  const { closing, requestClose } = useExitAnimation(onClose);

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

  const isGit = isCurrentFolderGit(listing, knownGitFlags);
  const parent = parentFolderPath(listing);
  const entries: FolderEntry[] = listing?.entries ?? [];

  const create = async () => {
    const current = listingRef.current;
    if (!current || !isCurrentFolderGit(current, flagsRef.current)) return;
    setCreating(true);
    setError("");
    try {
      const response = await fetch("./workspaces", {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(tokenRef.current) },
        body: JSON.stringify({ path: current.path })
      });
      if (!response.ok) {
        setError(await readCallFailure(response, "no se pudo crear el workspace"));
        return;
      }
      const body = (await response.json().catch(() => null)) as
        | { workspace?: unknown }
        | null
        | undefined;
      const created: Workspace = normalizeWorkspace(
        body?.workspace,
        folderLabel(current.path),
        current.path
      );
      onCreated(created);
      requestClose();
    } catch {
      setError("sin conexión — no se pudo crear el workspace");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-picker-title"
      className={`${closing ? "anim-backdrop-out" : "anim-backdrop-enter"} fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-3 backdrop-blur-sm sm:items-center`}
      onClick={requestClose}
    >
      <div
        className={`${closing ? "anim-panel-out" : "anim-panel-enter"} flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden rounded-[12px] border border-line bg-surface shadow-overlay`}
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 id="workspace-picker-title" className="min-w-0 flex-1 truncate text-[16px] font-medium text-ink">
            Nuevo workspace
          </h2>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={requestClose}
            className="btn-spring flex size-11 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div className="border-b border-line px-4 py-2.5">
          <p className="truncate font-mono text-[12px] text-ink-3" title={listing?.path ?? ""}>
            {listing?.path || "…"}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void load(parent)}
              disabled={!parent || loading}
              className="btn-spring inline-flex min-h-11 items-center gap-1.5 rounded-control border border-line bg-canvas px-3 text-[14px] text-ink hover:bg-hover disabled:opacity-40"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
              Subir
            </button>
            {listing && (
              <span
                className="inline-flex min-h-7 items-center rounded-full px-2.5 text-[12px] font-medium"
                style={
                  isGit
                    ? { background: "var(--green-tint)", color: "var(--green)" }
                    : { background: "var(--field)", color: "var(--ink-3)" }
                }
              >
                {isGit ? "repo git" : "sin .git"}
              </span>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {error !== "" && (
            <InlineAlert role="alert" message={error} onDismiss={() => setError("")} className="mx-1 my-1" />
          )}
          {loading && entries.length === 0 && (
            <div role="status" aria-label="Cargando carpetas" className="flex flex-col">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="flex min-h-11 items-center gap-2.5 rounded-control px-2.5 py-1.5" aria-hidden="true">
                  <span className="relative size-5 shrink-0">
                    <span className="anim-skeleton absolute inset-0 rounded-[4px]" />
                  </span>
                  <span className={`relative min-w-0 flex-1 ${row % 2 === 0 ? "max-w-[160px]" : "max-w-[120px]"}`}>
                    <span className="anim-skeleton absolute inset-0 rounded-[5px]" />
                    <span className="invisible relative block truncate text-[15px] leading-snug">carpeta</span>
                  </span>
                  {row % 2 === 0 && (
                    <span className="relative ml-auto shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-snug">
                      <span className="anim-skeleton absolute inset-0 rounded-full" />
                      <span className="invisible relative">git</span>
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {!loading && error === "" && entries.length === 0 && (
            <p className="px-3 py-4 text-[14px] text-ink-3">Esta carpeta no tiene subcarpetas.</p>
          )}
          <ul key={listing?.path ?? "root"} className="anim-panel-enter flex flex-col">
            {entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  onClick={() => void load(entry.path)}
                  className="btn-row-spring flex min-h-11 w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-[15px] text-ink hover:bg-hover"
                >
                  <span className="flex size-5 shrink-0 items-center justify-center text-ink-2" aria-hidden="true">
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                    </svg>
                  </span>
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  {entry.isGit && (
                    <span
                      className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
                      style={{ background: "var(--green-tint)", color: "var(--green)" }}
                    >
                      git
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <footer className="border-t border-line p-3">
          <button
            type="button"
            onClick={() => void create()}
            disabled={!isGit || creating || loading}
            className="btn-spring flex min-h-11 w-full items-center justify-center rounded-control bg-accent px-4 text-[15px] font-semibold text-white hover:brightness-105 disabled:bg-hover-2 disabled:text-ink-3"
          >
            {creating ? "Creando…" : "Crear workspace"}
          </button>
        </footer>
      </div>
    </div>
  );
}
