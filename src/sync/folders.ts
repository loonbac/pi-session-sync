import { readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";

export type FolderListErrorCode = "outside_root" | "not_found" | "not_directory";

export class FolderListError extends Error {
  readonly code: FolderListErrorCode;
  constructor(code: FolderListErrorCode, detail?: string) {
    super(`folder listing failed: ${code}${detail ? ` (${detail})` : ""}`);
    this.name = "FolderListError";
    this.code = code;
  }
}

export interface FolderEntry {
  name: string;
  path: string;
  isGit: boolean;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  entries: FolderEntry[];
}

/**
 * True when `<path>/.git` exists — a directory in a normal clone, a file in a
 * worktree or submodule; both are repos the PWA can offer as a workspace (S3).
 */
export function isGitDirectory(path: string): boolean {
  try {
    statSync(join(path, ".git"));
    return true;
  } catch {
    return false;
  }
}

function withinRoot(target: string, rootReal: string): boolean {
  // A root of "/" ends with the separator already; concatenating another would
  // make every path look outside. Normalize the prefix instead.
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  return target === rootReal || target.startsWith(prefix);
}

/**
 * The daemon-host folder explorer the PWA's «Nuevo workspace» walks (S3).
 *
 * Only visible subdirectories are listed, each marked with `isGit`. The
 * requested path is resolved through `realpath` and must stay inside
 * `realpath(root)` — symlinks included — or the listing is refused with
 * `outside_root` (HTTP 403). `parent` is the clamped parent directory, null
 * at the root itself.
 */
export function listFolders(options: { root: string; path?: string }): FolderListing {
  let rootReal: string;
  try {
    rootReal = realpathSync(options.root);
  } catch {
    throw new FolderListError("not_found", `root ${options.root} does not exist`);
  }

  const requested = options.path?.trim() || rootReal;
  let requestedReal: string;
  try {
    requestedReal = realpathSync(requested);
  } catch {
    throw new FolderListError("not_found", `path ${requested} does not exist`);
  }
  if (!withinRoot(requestedReal, rootReal)) {
    throw new FolderListError("outside_root", `${requestedReal} is outside ${rootReal}`);
  }

  const stats = statSync(requestedReal);
  if (!stats.isDirectory()) {
    throw new FolderListError("not_directory", `${requestedReal} is not a directory`);
  }

  const entries: FolderEntry[] = [];
  for (const dirent of readdirSync(requestedReal, { withFileTypes: true })) {
    if (dirent.name.startsWith(".")) continue;
    const real = (() => {
      try {
        return realpathSync(join(requestedReal, dirent.name));
      } catch {
        return null;
      }
    })();
    // Un symlink roto o que escapa de la raíz no se lista: la navegación
    // posterior recibiría un 403 de todos modos, así que no ofrezcas la puerta.
    if (real === null || !withinRoot(real, rootReal)) continue;
    let isDirectory = false;
    try {
      isDirectory = statSync(real).isDirectory();
    } catch {
      continue;
    }
    if (!isDirectory) continue;
    entries.push({ name: dirent.name, path: real, isGit: isGitDirectory(real) });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  return {
    path: requestedReal,
    parent: requestedReal === rootReal ? null : dirname(requestedReal),
    entries
  };
}
