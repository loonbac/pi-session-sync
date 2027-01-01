import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { parsePorcelainV2Status, type GitChangeCode } from "./workspace-git.js";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 6_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_FILES_LISTED = 3_000;
const MAX_FILE_BYTES = 1_048_576;
const MAX_WALK_DEPTH = 7;

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".next",
  ".venv",
  "venv",
  "__pycache__",
  ".svelte-kit",
  ".turbo",
  ".cache",
  "coverage",
  ".worktrees"
]);

export type WorkspaceFileStatusBucket = "staged" | "unstaged" | "untracked" | "conflicted";

export interface WorkspaceFileEntry {
  /** Workspace-relative POSIX path. */
  path: string;
  status: GitChangeCode | null;
  bucket: WorkspaceFileStatusBucket | null;
  /** Index (staged) change code, when the file also has staged changes. */
  stagedStatus: GitChangeCode | null;
  /** Worktree (unstaged) change code, when the file also has unstaged changes. */
  unstagedStatus: GitChangeCode | null;
  /** True when gitignore excludes this entry (shown greyed, VS Code style). */
  ignored: boolean;
  /** True for collapsed placeholder folders of ignored directories (lazy). */
  stub: boolean;
}

export type WorkspaceFileErrorCode = "invalid_path" | "not_found" | "not_file" | "too_large" | "binary";

export class WorkspaceFileError extends Error {
  readonly code: WorkspaceFileErrorCode;

  constructor(code: WorkspaceFileErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceFileError";
    this.code = code;
  }
}

async function runGitList(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" }
    });
    return stdout;
  } catch {
    return null;
  }
}

function buildStatusMap(statusStdout: string): Map<
  string,
  { status: GitChangeCode; bucket: WorkspaceFileStatusBucket; stagedStatus: GitChangeCode | null; unstagedStatus: GitChangeCode | null }
> {
  const map = new Map<
    string,
    { status: GitChangeCode; bucket: WorkspaceFileStatusBucket; stagedStatus: GitChangeCode | null; unstagedStatus: GitChangeCode | null }
  >();
  try {
    const parsed = parsePorcelainV2Status(statusStdout);
    const put = (items: { path: string; status: GitChangeCode }[], bucket: WorkspaceFileStatusBucket) => {
      for (const item of items) {
        const existing = map.get(item.path);
        const entry = {
          status: item.status,
          bucket,
          stagedStatus: existing?.stagedStatus ?? null,
          unstagedStatus: existing?.unstagedStatus ?? null
        };
        if (bucket === "staged") entry.stagedStatus = item.status;
        if (bucket === "unstaged") entry.unstagedStatus = item.status;
        // Conflicts win overall; unstaged wins over staged as primary.
        if (bucket === "conflicted" || !existing || (bucket === "unstaged" && existing.bucket === "staged")) {
          map.set(item.path, entry);
        } else if (existing) {
          if (bucket === "staged") existing.stagedStatus = item.status;
          if (bucket === "unstaged") existing.unstagedStatus = item.status;
        }
      }
    };
    put(parsed.workingTree.staged, "staged");
    put(parsed.workingTree.unstaged, "unstaged");
    put(parsed.workingTree.untracked, "untracked");
    put(parsed.workingTree.conflicted, "conflicted");
  } catch {
    // A status parse failure still leaves the plain file list usable.
  }
  return map;
}

function walkFallbackFiles(root: string, dir: string, depth: number, out: string[]): void {
  if (depth > MAX_WALK_DEPTH || out.length >= MAX_FILES_LISTED) return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  names.sort();
  for (const name of names) {
    if (out.length >= MAX_FILES_LISTED) return;
    const full = join(dir, name);
    let isDir = false;
    let isSymlink = false;
    try {
      const lst = lstatSync(full);
      isSymlink = lst.isSymbolicLink();
      isDir = lst.isDirectory();
    } catch {
      continue;
    }
    // Nunca seguir symlinks: un enlace a un directorio externo no debe
    // enumerar contenido fuera del workspace (el lector ya lo rechaza).
    if (isSymlink) continue;
    if (isDir) {
      if (!SKIP_DIRS.has(name)) walkFallbackFiles(root, full, depth + 1, out);
    } else {
      out.push(relative(root, full).split(sep).join("/"));
    }
  }
}

/**
 * Lists workspace files (git-tracked + untracked, gitignore-aware) with a
 * per-file git status indicator (`M`/`A`/`D`/`R`/`?`/`U`) like VS Code's
 * explorer decorations. Non-git folders fall back to a bounded walk.
 */
export async function listWorkspaceFiles(
  workspacePath: string,
  prefix?: string
): Promise<WorkspaceFileEntry[]> {
  const root = resolve(workspacePath);
  if (prefix !== undefined && prefix !== "") {
    return listWorkspaceFilesUnderPrefix(root, prefix);
  }
  const filesStdout = await runGitList(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const paths: string[] = [];
  let statusMap = new Map<string, { status: GitChangeCode; bucket: WorkspaceFileStatusBucket; stagedStatus: GitChangeCode | null; unstagedStatus: GitChangeCode | null }>();

  if (filesStdout !== null) {
    for (const entry of filesStdout.split("\0")) {
      if (!entry) continue;
      paths.push(entry);
      if (paths.length >= MAX_FILES_LISTED) break;
    }
    const statusStdout = await runGitList(root, [
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=all"
    ]);
    if (statusStdout !== null) {
      statusMap = buildStatusMap(statusStdout);
    }
  } else {
    walkFallbackFiles(root, root, 0, paths);
  }

  // Deleted paths (staged/unstaged D) are absent from ls-files but present
  // in the status map: include them so the explorer shows the deletion.
  for (const path of statusMap.keys()) {
    if (!paths.includes(path)) paths.push(path);
  }
  const entries: WorkspaceFileEntry[] = paths.map((path) => {
    const found = statusMap.get(path);
    return {
      path,
      status: found ? found.status : null,
      bucket: found ? found.bucket : null,
      stagedStatus: found ? found.stagedStatus : null,
      unstagedStatus: found ? found.unstagedStatus : null,
      ignored: false,
      stub: false
    };
  });
  entries.sort((a, b) => a.path.localeCompare(b.path));

  // Ignored entries (VS Code shows them greyed): top-level ignored files are
  // listed directly; ignored directories become collapsed stubs whose
  // contents load lazily via ?prefix= (avoids enumerating node_modules).
  if (filesStdout !== null) {
    const ignoredStdout = await runGitList(root, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard"
    ]);
    if (ignoredStdout !== null) {
      const listed = new Set(entries.map((e) => e.path));
      const stubs = new Set<string>();
      for (const rawPath of ignoredStdout.split("\0")) {
        if (!rawPath) continue;
        const slash = rawPath.indexOf("/");
        if (slash < 0) {
          if (!listed.has(rawPath)) {
            entries.push({
              path: rawPath,
              status: null,
              bucket: null,
              stagedStatus: null,
              unstagedStatus: null,
              ignored: true,
              stub: false
            });
          }
        } else {
          const dir = rawPath.slice(0, slash);
          if (!SKIP_ROOT_STUBS.has(dir)) stubs.add(dir);
        }
        if (stubs.size >= 50) break;
      }
      for (const dir of stubs) {
        const stubPath = `${dir}/`;
        if (!listed.has(stubPath)) {
          entries.push({
            path: stubPath,
            status: null,
            bucket: null,
            stagedStatus: null,
            unstagedStatus: null,
            ignored: true,
            stub: true
          });
        }
      }
      entries.sort((a, b) => a.path.localeCompare(b.path));
    }
  }
  return entries;
}

const SKIP_ROOT_STUBS = new Set([".git"]);

function assertSafePrefix(root: string, prefix: string): string {
  const rel = prefix.trim().replace(/\/$/, "");
  if (
    !rel ||
    rel.length > 512 ||
    rel.includes("\0") ||
    isAbsolute(rel) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rel) ||
    rel.split(/[\\/]/).some((part) => part === "..")
  ) {
    throw new WorkspaceFileError("invalid_path", "Ruta de carpeta inválida.");
  }
  const candidate = resolve(root, rel);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    throw new WorkspaceFileError("invalid_path", "Ruta fuera del workspace.");
  }
  // El propio prefijo no puede ser un symlink ni resolver fuera del root:
  // listar un enlace escaparía nombres fuera del workspace.
  try {
    if (lstatSync(candidate).isSymbolicLink()) {
      throw new WorkspaceFileError("invalid_path", "Ruta fuera del workspace.");
    }
    const realRoot = realpathSync(root);
    const realCandidate = realpathSync(candidate);
    if (realCandidate !== realRoot && !realCandidate.startsWith(`${realRoot}${sep}`)) {
      throw new WorkspaceFileError("invalid_path", "Ruta fuera del workspace.");
    }
  } catch (error) {
    if (error instanceof WorkspaceFileError) throw error;
    throw new WorkspaceFileError("not_found", "La carpeta no existe en este workspace.");
  }
  return candidate;
}

/**
 * Lazily lists one subtree (used to expand ignored stub folders). Walk is
 * bounded and never follows symlinked directories.
 */
function listWorkspaceFilesUnderPrefix(root: string, prefix: string): WorkspaceFileEntry[] {
  const dir = assertSafePrefix(root, prefix);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new WorkspaceFileError("not_found", "La carpeta no existe en este workspace.");
  }
  const out: string[] = [];
  walkFallbackFiles(root, dir, 0, out);
  return out
    .map((path) => ({
      path,
      status: null,
      bucket: null,
      stagedStatus: null,
      unstagedStatus: null,
      ignored: true,
      stub: false
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".json": "JSON",
  ".md": "Markdown",
  ".rs": "Rust",
  ".py": "Python",
  ".go": "Go",
  ".css": "CSS",
  ".scss": "SCSS",
  ".html": "HTML",
  ".xml": "XML",
  ".yml": "YAML",
  ".yaml": "YAML",
  ".toml": "TOML",
  ".sh": "Shell",
  ".bash": "Shell",
  ".zsh": "Shell",
  ".sql": "SQL",
  ".java": "Java",
  ".c": "C",
  ".h": "C",
  ".cpp": "C++",
  ".cc": "C++",
  ".rb": "Ruby",
  ".php": "PHP",
  ".swift": "Swift",
  ".kt": "Kotlin",
  ".lua": "Lua"
};

export function workspaceFileLanguage(path: string): string {
  const base = path.split("/").pop() ?? path;
  if (base === "Dockerfile" || base === "Makefile") return base;
  return LANGUAGE_BY_EXTENSION[extname(base).toLowerCase()] ?? "Texto";
}

export interface WorkspaceTextFile {
  path: string;
  content: string;
  language: string;
  sizeBytes: number;
}

/**
 * Reads one workspace-relative text file for the read-only viewer. Rejects
 * absolute paths, `..` escapes, symlinks out of the workspace, directories,
 * oversized files, and binary content.
 */
export function readWorkspaceTextFile(workspacePath: string, requestedPath: string): WorkspaceTextFile {
  const rel = requestedPath.trim();
  if (
    !rel ||
    rel.length > 1024 ||
    rel.includes("\0") ||
    isAbsolute(rel) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rel) ||
    rel.split(/[\\/]/).some((part) => part === "..")
  ) {
    throw new WorkspaceFileError("invalid_path", "Ruta de archivo inválida.");
  }
  const root = resolve(workspacePath);
  const candidate = resolve(root, rel);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    throw new WorkspaceFileError("invalid_path", "Ruta fuera del workspace.");
  }
  if (!existsSync(candidate)) {
    throw new WorkspaceFileError("not_found", "El archivo no existe en este workspace.");
  }

  let realRoot: string;
  let realCandidate: string;
  try {
    realRoot = realpathSync(root);
    realCandidate = realpathSync(candidate);
  } catch {
    throw new WorkspaceFileError("not_found", "El archivo no existe en este workspace.");
  }
  if (realCandidate !== realRoot && !realCandidate.startsWith(`${realRoot}${sep}`)) {
    throw new WorkspaceFileError("invalid_path", "Ruta fuera del workspace.");
  }

  const stat = statSync(realCandidate);
  if (!stat.isFile()) {
    throw new WorkspaceFileError("not_file", "La ruta no es un archivo.");
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new WorkspaceFileError("too_large", "El archivo supera el límite de lectura (1 MiB).");
  }

  const buffer = readFileSync(realCandidate);
  if (buffer.includes(0)) {
    throw new WorkspaceFileError("binary", "El archivo es binario y no se puede mostrar como texto.");
  }

  const normalizedPath = relative(root, candidate).split(sep).join("/");
  return {
    path: normalizedPath,
    content: buffer.toString("utf8"),
    language: workspaceFileLanguage(normalizedPath),
    sizeBytes: stat.size
  };
}
