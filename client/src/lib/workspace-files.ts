/**
 * Helpers puros del explorador de archivos del workspace: normalización de
 * la lista del daemon, árbol por carpetas y conteos por estado git.
 */

export type WorkspaceFileChangeCode = "M" | "A" | "D" | "R" | "C" | "T" | "U" | "?";
export type WorkspaceFileStatusBucket = "staged" | "unstaged" | "untracked" | "conflicted";

export interface WorkspaceFileEntry {
  path: string;
  status: WorkspaceFileChangeCode | null;
  bucket: WorkspaceFileStatusBucket | null;
  stagedStatus: WorkspaceFileChangeCode | null;
  unstagedStatus: WorkspaceFileChangeCode | null;
  ignored: boolean;
  stub: boolean;
}

export interface WorkspaceFileTreeNode {
  name: string;
  path: string;
  kind: "folder" | "file";
  children: WorkspaceFileTreeNode[];
  entry: WorkspaceFileEntry | null;
  /** True si el árbol contiene algún archivo con cambios en esta carpeta. */
  hasChanges: boolean;
  /** Tono git agregado de la carpeta: conflict > unstaged > untracked > staged. */
  tone: "conflict" | "modified" | "untracked" | "staged" | null;
}

const VALID_CODES = new Set<WorkspaceFileChangeCode>(["M", "A", "D", "R", "C", "T", "U", "?"]);
const VALID_BUCKETS = new Set<WorkspaceFileStatusBucket>(["staged", "unstaged", "untracked", "conflicted"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Normaliza la respuesta de `GET /workspaces/:id/files` descartando entradas inválidas. */
export function normalizeWorkspaceFiles(raw: unknown): WorkspaceFileEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceFileEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.path !== "string") continue;
    const path = item.path.trim();
    if (!path || path.startsWith("/") || path.split("/").includes("..")) continue;
    const stub = item.stub === true;
    if (!stub && path.endsWith("/")) continue;
    const asCode = (v: unknown): WorkspaceFileChangeCode | null =>
      typeof v === "string" && VALID_CODES.has(v as WorkspaceFileChangeCode)
        ? (v as WorkspaceFileChangeCode)
        : null;
    out.push({
      path,
      status: asCode(item.status),
      bucket:
        typeof item.bucket === "string" && VALID_BUCKETS.has(item.bucket as WorkspaceFileStatusBucket)
          ? (item.bucket as WorkspaceFileStatusBucket)
          : null,
      stagedStatus: asCode(item.stagedStatus),
      unstagedStatus: asCode(item.unstagedStatus),
      ignored: item.ignored === true,
      stub
    });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

/** Conteos por estado para el resumen del explorador (estilo VS Code). */
export function summarizeWorkspaceFiles(files: readonly WorkspaceFileEntry[]): {
  total: number;
  changed: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
} {
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  let conflicted = 0;
  let changed = 0;
  for (const file of files) {
    if (file.bucket === "staged") staged++;
    else if (file.bucket === "unstaged") unstaged++;
    else if (file.bucket === "untracked") untracked++;
    else if (file.bucket === "conflicted") conflicted++;
    if (file.status !== null) changed++;
  }
  return { total: files.length, changed, staged, unstaged, untracked, conflicted };
}

/** Tono git de un archivo: conflicto > modificado sin stage > sin seguimiento > staged. */
export function entryTone(entry: WorkspaceFileEntry): WorkspaceFileTreeNode["tone"] {
  if (entry.bucket === "conflicted" || entry.status === "U") return "conflict";
  if (entry.bucket === "unstaged") return "modified";
  if (entry.bucket === "untracked" || entry.status === "?") return "untracked";
  if (entry.bucket === "staged") return "staged";
  if (entry.status !== null) return "modified";
  return null;
}

const TONE_RANK: Record<string, number> = { conflict: 4, modified: 3, untracked: 2, staged: 1 };

export function strongerTone(
  a: WorkspaceFileTreeNode["tone"],
  b: WorkspaceFileTreeNode["tone"]
): WorkspaceFileTreeNode["tone"] {
  if (!a) return b;
  if (!b) return a;
  return (TONE_RANK[a] ?? 0) >= (TONE_RANK[b] ?? 0) ? a : b;
}

/** Rutas de todas las carpetas del árbol (para colapsar todo por defecto). */
export function collectFolderPaths(nodes: readonly WorkspaceFileTreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly WorkspaceFileTreeNode[]) => {
    for (const node of list) {
      if (node.kind === "folder") {
        out.push(node.path);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

/** Construye el árbol de carpetas/archivos desde rutas relativas POSIX. */
export function buildWorkspaceFileTree(files: readonly WorkspaceFileEntry[]): WorkspaceFileTreeNode[] {
  const root: WorkspaceFileTreeNode = {
    name: "",
    path: "",
    kind: "folder",
    children: [],
    entry: null,
    hasChanges: false,
    tone: null
  };

  for (const entry of files) {
    if (entry.stub) {
      const folderPath = entry.path.replace(/\/$/, "");
      const name = folderPath.split("/").pop() ?? folderPath;
      if (!root.children.some((c) => c.path === folderPath)) {
        root.children.push({
          name,
          path: folderPath,
          kind: "folder",
          children: [],
          entry,
          hasChanges: false,
          tone: null
        });
      }
      continue;
    }
    const parts = entry.path.split("/").filter((part) => part.length > 0);
    if (parts.length === 0) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const folderPath = parts.slice(0, i + 1).join("/");
      let child = node.children.find((c) => c.kind === "folder" && c.path === folderPath);
      if (!child) {
        child = {
          name: parts[i]!,
          path: folderPath,
          kind: "folder",
          children: [],
          entry: null,
          hasChanges: false,
          tone: null
        };
        node.children.push(child);
      }
      node = child;
    }
    node.children.push({
      name: parts[parts.length - 1]!,
      path: entry.path,
      kind: "file",
      children: [],
      entry,
      hasChanges: entry.status !== null,
      tone: entryTone(entry)
    });
  }

  const finish = (node: WorkspaceFileTreeNode): boolean => {
    node.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    let changed = node.kind === "file" ? node.hasChanges : false;
    let tone: WorkspaceFileTreeNode["tone"] = node.tone;
    for (const child of node.children) {
      if (finish(child)) changed = true;
      tone = strongerTone(tone, child.tone);
    }
    node.hasChanges = changed;
    node.tone = tone;
    return changed;
  };
  finish(root);
  return root.children;
}

/** Filtra por texto libre en la ruta; con soloCambios conserva los marcados por git. */
export function filterWorkspaceFiles(
  files: readonly WorkspaceFileEntry[],
  query: string,
  onlyChanged: boolean
): WorkspaceFileEntry[] {
  const q = query.trim().toLowerCase();
  return files.filter((file) => {
    if (onlyChanged && file.status === null) return false;
    if (!q) return true;
    return file.path.toLowerCase().includes(q);
  });
}

/** Etiqueta en español del estado git de un archivo (tooltip del indicador). */
export function describeWorkspaceFileStatus(entry: WorkspaceFileEntry): string {
  if (entry.status === null) return "Sin cambios";
  if (entry.bucket === "conflicted" || entry.status === "U") return "en conflicto";
  if (entry.bucket === "untracked" || entry.status === "?") return "sin seguimiento";
  const codeLabel =
    entry.status === "M"
      ? "modificado"
      : entry.status === "A"
        ? "añadido"
        : entry.status === "D"
          ? "eliminado"
          : entry.status === "R"
            ? "renombrado"
            : "cambiado";
  return entry.bucket === "unstaged" ? `${codeLabel} sin stage` : `${codeLabel} en stage`;
}
