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
  /** Display order in the PWA list (0-based, dense after normalization). */
  order: number;
}

export interface WorkspaceStore {
  /** Los workspaces guardados en su orden de visualización (`order`, creado primero como desempate). */
  list(): WorkspaceRecord[];
  /**
   * Reordena según `ids` (los no listados conservan su orden relativo al final).
   * Devuelve false sin tocar nada si algún id no existe.
   */
  reorder(ids: string[]): boolean;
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
      const rawOrder = (entry as { order?: unknown }).order;
      records.push({
        id: entry.id,
        path: entry.path,
        name: entry.name || basename(entry.path),
        createdAt: entry.createdAt,
        order:
          typeof rawOrder === "number" && Number.isFinite(rawOrder) ? rawOrder : Number.MAX_SAFE_INTEGER
      });
    }
    // Normalize to a dense order: explicit order first, createdAt as tiebreak;
    // legacy records without order keep their creation sequence at the end.
    records.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
    records.forEach((record, index) => {
      record.order = index;
    });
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
      return [...workspaces]
        .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
        .map((record) => ({ ...record }));
    },
    reorder(ids: string[]): boolean {
      const uniqueIds = [...new Set(ids)];
      const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
      if (uniqueIds.some((id) => typeof id !== "string" || !byId.has(id))) return false;
      const front = uniqueIds.map((id) => byId.get(id)!);
      const frontSet = new Set(uniqueIds);
      const rest = [...workspaces]
        .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
        .filter((workspace) => !frontSet.has(workspace.id));
      workspaces = [...front, ...rest];
      workspaces.forEach((record, index) => {
        record.order = index;
      });
      persist(workspaces);
      return true;
    },
    add(path: string): WorkspaceRecord {
      const normalized = resolve(path);
      const existing = workspaces.find((workspace) => workspace.path === normalized);
      if (existing) return existing;
      const record: WorkspaceRecord = {
        id: randomUUID(),
        name: basename(normalized),
        path: normalized,
        createdAt: Date.now(),
        order: workspaces.reduce((max, workspace) => Math.max(max, workspace.order), -1) + 1
      };
      workspaces = [...workspaces, record];
      persist(workspaces);
      return { ...record };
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
