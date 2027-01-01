/**
 * Helpers puros para el drawer de estado Git de un workspace:
 * normalización de respuestas, formato relativo de fechas y división de rutas.
 */

export type GitRepoOperation = "clean" | "merge" | "rebase" | "cherry-pick" | "revert" | "bisect";
export type GitChangeCode = "M" | "A" | "D" | "R" | "C" | "T" | "U" | "?";

export interface GitHeadInfo {
  branch: string | null;
  detached: boolean;
  unborn: boolean;
  oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  operation: GitRepoOperation;
  defaultBranch: string | null;
}

export interface GitFileChange {
  path: string;
  status: GitChangeCode;
  origPath?: string;
}

export interface GitWorkingTree {
  clean: boolean;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  untracked: GitFileChange[];
  conflicted: GitFileChange[];
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
  truncated: boolean;
}

export interface GitLocalBranch {
  name: string;
  current: boolean;
  oid: string;
  subject: string;
  author: string;
  committedAt: number;
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
  merged: boolean;
  worktreePath: string | null;
}

export interface GitRemoteBranch {
  name: string;
  remote: string;
  oid: string;
  subject: string;
  committedAt: number;
}

export interface GitWorktreeEntry {
  path: string;
  branch: string | null;
  oid: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  isMain: boolean;
}

export interface GitCommitEntry {
  oid: string;
  parents: string[];
  subject: string;
  author: string;
  committedAt: number;
  refs: string[];
}

export interface GitStashEntry {
  ref: string;
  message: string;
  createdAt: number;
}

export interface GitTagEntry {
  name: string;
  oid: string;
  createdAt: number;
  subject: string;
}

export interface GitRemoteEntry {
  name: string;
  url: string;
}

export interface WorkspaceGitSnapshot {
  workspaceId: string;
  workspaceName: string;
  workspacePath: string;
  fetchedAt: number;
  head: GitHeadInfo;
  workingTree: GitWorkingTree;
  branches: GitLocalBranch[];
  remoteBranches: GitRemoteBranch[];
  worktrees: GitWorktreeEntry[];
  recentCommits: GitCommitEntry[];
  stashes: GitStashEntry[];
  tags: GitTagEntry[];
  remotes: GitRemoteEntry[];
}

const VALID_OPERATIONS = new Set<GitRepoOperation>([
  "clean",
  "merge",
  "rebase",
  "cherry-pick",
  "revert",
  "bisect"
]);

const VALID_CHANGE_CODES = new Set<GitChangeCode>(["M", "A", "D", "R", "C", "T", "U", "?"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function asChangeCode(value: unknown): GitChangeCode {
  return typeof value === "string" && VALID_CHANGE_CODES.has(value as GitChangeCode)
    ? (value as GitChangeCode)
    : "M";
}

function normalizeFileChanges(raw: unknown): GitFileChange[] {
  if (!Array.isArray(raw)) return [];
  const list: GitFileChange[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.path !== "string" || item.path.length === 0) continue;
    const origPath = asNullableString(item.origPath);
    list.push({
      path: item.path,
      status: asChangeCode(item.status),
      ...(origPath ? { origPath } : {})
    });
  }
  return list;
}

/**
 * Normaliza la respuesta de `GET /workspaces/:id/git` para que la UI nunca
 * falle ante campos faltantes o payloads parciales.
 */
export function normalizeWorkspaceGitSnapshot(
  raw: unknown,
  fallback: { id: string; name: string; path: string }
): WorkspaceGitSnapshot {
  const root = isRecord(raw) ? raw : {};
  const rawHead = isRecord(root.head) ? root.head : {};
  const rawTree = isRecord(root.workingTree) ? root.workingTree : {};
  const rawCounts = isRecord(rawTree.counts) ? rawTree.counts : {};

  const operationRaw = asString(rawHead.operation, "clean") as GitRepoOperation;
  const operation: GitRepoOperation = VALID_OPERATIONS.has(operationRaw) ? operationRaw : "clean";

  const staged = normalizeFileChanges(rawTree.staged);
  const unstaged = normalizeFileChanges(rawTree.unstaged);
  const untracked = normalizeFileChanges(rawTree.untracked);
  const conflicted = normalizeFileChanges(rawTree.conflicted);

  const counts = {
    staged: asNonNegativeInt(rawCounts.staged) || staged.length,
    unstaged: asNonNegativeInt(rawCounts.unstaged) || unstaged.length,
    untracked: asNonNegativeInt(rawCounts.untracked) || untracked.length,
    conflicted: asNonNegativeInt(rawCounts.conflicted) || conflicted.length
  };

  const branches: GitLocalBranch[] = Array.isArray(root.branches)
    ? root.branches
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.name === "string" && item.name.length > 0)
        .map((item) => ({
          name: item.name as string,
          current: Boolean(item.current),
          oid: asString(item.oid),
          subject: asString(item.subject),
          author: asString(item.author),
          committedAt: asNonNegativeInt(item.committedAt),
          upstream: asNullableString(item.upstream),
          upstreamGone: Boolean(item.upstreamGone),
          ahead: asNonNegativeInt(item.ahead),
          behind: asNonNegativeInt(item.behind),
          merged: Boolean(item.merged),
          worktreePath: asNullableString(item.worktreePath)
        }))
    : [];

  const remoteBranches: GitRemoteBranch[] = Array.isArray(root.remoteBranches)
    ? root.remoteBranches
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.name === "string" && item.name.length > 0)
        .map((item) => ({
          name: item.name as string,
          remote: asString(item.remote, (item.name as string).split("/")[0] ?? "origin"),
          oid: asString(item.oid),
          subject: asString(item.subject),
          committedAt: asNonNegativeInt(item.committedAt)
        }))
    : [];

  const worktrees: GitWorktreeEntry[] = Array.isArray(root.worktrees)
    ? root.worktrees
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.path === "string" && item.path.length > 0)
        .map((item) => ({
          path: item.path as string,
          branch: asNullableString(item.branch),
          oid: asNullableString(item.oid),
          detached: Boolean(item.detached),
          bare: Boolean(item.bare),
          locked: Boolean(item.locked),
          prunable: Boolean(item.prunable),
          isMain: Boolean(item.isMain)
        }))
    : [];

  const recentCommits: GitCommitEntry[] = Array.isArray(root.recentCommits)
    ? root.recentCommits
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.oid === "string" && item.oid.length > 0)
        .map((item) => ({
          oid: item.oid as string,
          parents: Array.isArray(item.parents) ? item.parents.filter((p): p is string => typeof p === "string") : [],
          subject: asString(item.subject),
          author: asString(item.author),
          committedAt: asNonNegativeInt(item.committedAt),
          refs: Array.isArray(item.refs) ? item.refs.filter((r): r is string => typeof r === "string") : []
        }))
    : [];

  const stashes: GitStashEntry[] = Array.isArray(root.stashes)
    ? root.stashes
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.ref === "string" && item.ref.length > 0)
        .map((item) => ({
          ref: item.ref as string,
          message: asString(item.message),
          createdAt: asNonNegativeInt(item.createdAt)
        }))
    : [];

  const tags: GitTagEntry[] = Array.isArray(root.tags)
    ? root.tags
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.name === "string" && item.name.length > 0)
        .map((item) => ({
          name: item.name as string,
          oid: asString(item.oid),
          createdAt: asNonNegativeInt(item.createdAt),
          subject: asString(item.subject)
        }))
    : [];

  const remotes: GitRemoteEntry[] = Array.isArray(root.remotes)
    ? root.remotes
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.name === "string" && typeof item.url === "string")
        .map((item) => ({
          name: item.name as string,
          url: item.url as string
        }))
    : [];

  return {
    workspaceId: asString(root.workspaceId, fallback.id),
    workspaceName: asString(root.workspaceName, fallback.name),
    workspacePath: asString(root.workspacePath, fallback.path),
    fetchedAt: asNonNegativeInt(root.fetchedAt),
    head: {
      branch: asNullableString(rawHead.branch),
      detached: Boolean(rawHead.detached),
      unborn: Boolean(rawHead.unborn),
      oid: asNullableString(rawHead.oid),
      upstream: asNullableString(rawHead.upstream),
      ahead: asNonNegativeInt(rawHead.ahead),
      behind: asNonNegativeInt(rawHead.behind),
      operation,
      defaultBranch: asNullableString(rawHead.defaultBranch)
    },
    workingTree: {
      clean:
        counts.staged === 0 &&
        counts.unstaged === 0 &&
        counts.untracked === 0 &&
        counts.conflicted === 0,
      staged,
      unstaged,
      untracked,
      conflicted,
      counts,
      truncated: Boolean(rawTree.truncated)
    },
    branches,
    remoteBranches,
    worktrees,
    recentCommits,
    stashes,
    tags,
    remotes
  };
}

/** Total de cambios en el árbol de trabajo (stage + sin stage + sin seguir + conflictos). */
export function totalWorkingTreeChanges(tree: GitWorkingTree): number {
  return tree.counts.conflicted + tree.counts.staged + tree.counts.unstaged + tree.counts.untracked;
}

/** Etiqueta humana en español para la operación git en curso. */
export function formatGitOperation(operation: GitRepoOperation): string | null {
  switch (operation) {
    case "clean":
      return null;
    case "merge":
      return "Merge en curso";
    case "rebase":
      return "Rebase en curso";
    case "cherry-pick":
      return "Cherry-pick en curso";
    case "revert":
      return "Revert en curso";
    case "bisect":
      return "Bisect en curso";
  }
}

/** Divide una ruta relativa en directorio tenue + nombre de archivo resaltado. */
export function splitGitPath(filePath: string): { dir: string; file: string } {
  const slash = filePath.lastIndexOf("/");
  if (slash < 0) return { dir: "", file: filePath };
  return {
    dir: filePath.slice(0, slash + 1),
    file: filePath.slice(slash + 1)
  };
}

/** Tiempo relativo compacto en español para fechas de commits/ramas/stashes. */
export function formatGitRelativeTime(timestampMs: number, now = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const deltaSeconds = Math.max(0, Math.floor((now - timestampMs) / 1000));
  if (deltaSeconds < 60) return "ahora";
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `hace ${days} d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `hace ${months} mes${months === 1 ? "" : "es"}`;
  const years = Math.floor(months / 12);
  return `hace ${years} año${years === 1 ? "" : "s"}`;
}

/** Filtra ramas locales o remotas por nombre o mensaje del último commit. */
export function filterGitBranches<T extends { name: string; subject: string }>(
  branches: readonly T[],
  query: string
): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...branches];
  return branches.filter(
    (branch) =>
      branch.name.toLowerCase().includes(normalized) ||
      branch.subject.toLowerCase().includes(normalized)
  );
}
