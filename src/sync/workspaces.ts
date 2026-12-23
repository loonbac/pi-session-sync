import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

/**
 * Un workspace gestionado por el daemon: la carpeta git desde la que la PWA
 * puede abrir o reanudar sesiones de Pi (S3 de odd/tasks/pi-session-manager.md).
 */
export interface WorkspaceRecord {
  id: string;
  name: string;
  path: string;
  createdAt: number;
}

export interface WorkspaceStore {
  /** Los workspaces guardados, ordenados por `createdAt` (el orden prometido a la PWA). */
  list(): WorkspaceRecord[];
  /**
   * Registra una ruta, o devuelve la existente si ya estaba: la misma carpeta
   * añadida dos veces es un workspace, nunca dos.
   */
  add(path: string): WorkspaceRecord;
  /** Quita por id y devuelve el registro quitado, o undefined si no existía. */
  remove(id: string): WorkspaceRecord | undefined;
  get(id: string): WorkspaceRecord | undefined;
}

export interface WorkspaceStoreOptions {
  /** Ruta del JSON persistente (por defecto `$stateDir/workspaces.json`). */
  file: string;
}

interface WorkspaceFile {
  workspaces: WorkspaceRecord[];
}

function isWorkspaceRecord(value: unknown): value is WorkspaceRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" && record.id.length > 0 &&
    typeof record.path === "string" && record.path.length > 0 &&
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
  );
}

/**
 * El registro persistente de workspaces, en un JSON `{workspaces:[{id, name,
 * path, createdAt}]}` escrito de forma atómica (tmp + rename) con permisos
 * privados: la lista de carpetas del usuario no es pública.
 */
export function createWorkspaceStore(options: WorkspaceStoreOptions): WorkspaceStore {
  const { file } = options;

  function load(): WorkspaceRecord[] {
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as WorkspaceFile).workspaces)) {
      return [];
    }
    // Dedupe por ruta al cargar: un archivo editado a mano no rompe el contrato.
    const seen = new Set<string>();
    const records: WorkspaceRecord[] = [];
    for (const entry of (parsed as WorkspaceFile).workspaces) {
      if (!isWorkspaceRecord(entry)) continue;
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      records.push({
        id: entry.id,
        path: entry.path,
        name: entry.name || basename(entry.path),
        createdAt: entry.createdAt
      });
    }
    return records;
  }

  function persist(workspaces: WorkspaceRecord[]): void {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ workspaces } satisfies WorkspaceFile, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }

  let workspaces: WorkspaceRecord[] = load();

  return {
    list(): WorkspaceRecord[] {
      return [...workspaces].sort((a, b) => a.createdAt - b.createdAt);
    },
    add(path: string): WorkspaceRecord {
      const normalized = resolve(path);
      const existing = workspaces.find((workspace) => workspace.path === normalized);
      if (existing) return existing;
      const record: WorkspaceRecord = {
        id: randomUUID(),
        name: basename(normalized),
        path: normalized,
        createdAt: Date.now()
      };
      workspaces = [...workspaces, record];
      persist(workspaces);
      return record;
    },
    remove(id: string): WorkspaceRecord | undefined {
      const index = workspaces.findIndex((workspace) => workspace.id === id);
      if (index < 0) return undefined;
      const [removed] = workspaces.splice(index, 1);
      persist(workspaces);
      return removed;
    },
    get(id: string): WorkspaceRecord | undefined {
      return workspaces.find((workspace) => workspace.id === id);
    }
  };
}
