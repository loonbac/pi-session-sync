/**
 * Workspaces gestionados por el daemon (S3/S4 de
 * odd/tasks/pi-session-manager.md): formas de datos, etiquetas y
 * normalización de respuestas. La lógica de red vive en los componentes.
 */

import { normalizeFolderPath, workspaceNameFromPath } from "./folders";

export interface Workspace {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  /** Display order assigned by the daemon (drag reorder); absent on legacy payloads. */
  order?: number;
}

export interface WorkspaceWithSessions<T> {
  workspace: Workspace;
  sessions: T[];
}

/**
 * Normaliza la ruta de un workspace o de una sesión para compararlas por
 * igualdad exacta: recorta espacios y quita barras finales sobrantes,
 * conservando la raíz `/`. Comparte la regla con `normalizeFolderPath`.
 */
export function normalizeWorkspacePath(path: string | null | undefined): string {
  return normalizeFolderPath(path ?? "");
}

/**
 * Reparte las sesiones activas entre los workspaces registrados y las que
 * no pertenecen a ninguno. Una sesión cae en el workspace cuya ruta
 * normalizada coincide con su `cwd`; dentro del workspace se ordenan por
 * `startedAt` ascendente (con `sessionId` como desempate), la misma
 * convención del rail. Las sesiones que no coinciden se devuelven en
 * `unmatched` para que sigan pintándose agrupadas por proyecto.
 */
export function partitionSessionsByWorkspaces<T extends { sessionId: string; cwd?: string; startedAt?: number }>(
  workspaces: readonly Workspace[],
  sessions: readonly T[]
): { byWorkspace: WorkspaceWithSessions<T>[]; unmatched: T[] } {
  const roots = workspaces.map((workspace) => normalizeWorkspacePath(workspace.path));
  const buckets = new Map<string, T[]>();
  for (const root of roots) {
    if (root && !buckets.has(root)) buckets.set(root, []);
  }
  const unmatched: T[] = [];
  for (const session of sessions) {
    const key = normalizeWorkspacePath(session.cwd);
    const bucket = key ? buckets.get(key) : undefined;
    if (bucket) bucket.push(session);
    else unmatched.push(session);
  }
  const byWorkspace = workspaces.map((workspace, index) => ({
    workspace,
    sessions: [...(buckets.get(roots[index]) ?? [])].sort((left, right) => {
      const leftAt = Number(left.startedAt) || 0;
      const rightAt = Number(right.startedAt) || 0;
      if (leftAt !== rightAt) return leftAt - rightAt;
      return String(left.sessionId).localeCompare(String(right.sessionId));
    })
  }));
  return { byWorkspace, unmatched };
}

export interface WorkspaceSession {
  sessionId: string;
  name: string;
  updatedAt: number;
  preview: string;
}

export interface StartSessionResult {
  sessionId: string;
  workspaceId: string;
  mode: string;
}

/** Convierte un timestamp numérico (ms o segundos) o ISO a milisegundos; `0` si no es válido. */
export function toEpochMs(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

/**
 * Normaliza un único workspace devuelto por `POST /workspaces`. Si la
 * respuesta llega incompleta, rellena id/nombre/ruta con lo ya conocido
 * (la ruta elegida) para que la UI pueda refrescar sin perder el elemento.
 */
export function normalizeWorkspace(raw: unknown, fallbackName: string, fallbackPath: string): Workspace {
  const item = (raw && typeof raw === "object" ? (raw as Partial<Workspace>) : {}) ?? {};
  const path = typeof item.path === "string" && item.path.trim() !== "" ? item.path : fallbackPath;
  return {
    id: typeof item.id === "string" && item.id.trim() !== "" ? item.id : path,
    name:
      typeof item.name === "string" && item.name.trim() !== ""
        ? item.name.trim()
        : workspaceNameFromPath(path) || fallbackName,
    path,
    createdAt: toEpochMs(item.createdAt),
    ...(typeof item.order === "number" && Number.isFinite(item.order) ? { order: item.order } : {})
  };
}

/**
 * Lista normalizada de workspaces: descarta entradas inválidas y conserva
 * el orden de visualización del servidor (`order`); `createdAt` solo desempata legados.
 */
export function normalizeWorkspaces(raw: unknown): Workspace[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Workspace =>
        Boolean(item) &&
        typeof (item as Workspace).id === "string" &&
        typeof (item as Workspace).path === "string"
    )
    .map((item) => ({
      id: item.id,
      name:
        typeof item.name === "string" && item.name.trim() !== ""
          ? item.name.trim()
          : workspaceNameFromPath(item.path),
      path: item.path,
      createdAt: toEpochMs(item.createdAt),
      ...(typeof item.order === "number" && Number.isFinite(item.order) ? { order: item.order } : {})
    }))
    // The daemon's display order wins; createdAt is only the legacy tiebreak.
    .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt);
}

/** Lista normalizada de sesiones reanudables de un workspace. */
export function normalizeWorkspaceSessions(raw: unknown): WorkspaceSession[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is WorkspaceSession =>
        Boolean(item) &&
        typeof (item as WorkspaceSession).sessionId === "string" &&
        (item as WorkspaceSession).sessionId.length > 0
    )
    .map((item) => ({
      sessionId: item.sessionId,
      name: typeof item.name === "string" && item.name.trim() !== "" ? item.name : item.sessionId,
      updatedAt: toEpochMs(item.updatedAt),
      preview: typeof item.preview === "string" ? item.preview : ""
    }));
}

/**
 * Fecha corta legible para `updatedAt` (epoch en ms o segundos). Sin fecha
 * válida devuelve cadena vacía; las fechas futuras se muestran como "ahora".
 */
export function formatWorkspaceSessionDate(updatedAt: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "";
  const ms = updatedAt < 1e12 ? updatedAt * 1000 : updatedAt;
  const seconds = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (seconds < 60) return "ahora";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours}h`;
  const days = Math.floor(hours / 24);
  return `hace ${days}d`;
}

/** Verdadero cuando un `sessionId` ya está abierto en la web. */
export function isSessionAlreadyOpen(
  sessionId: string,
  openSessionIds: ReadonlySet<string> | readonly string[]
): boolean {
  if (!sessionId) return false;
  return Array.isArray(openSessionIds)
    ? openSessionIds.includes(sessionId)
    : (openSessionIds as ReadonlySet<string>).has(sessionId);
}

/**
 * Texto de error legible para una respuesta fallida del daemon. Los códigos
 * con significado fijo (409, 403...) se explican solos; el resto conserva el
 * respaldo y, si lo hay, el detalle textual del cuerpo.
 */
export function describeCallFailure(status: number, fallback: string, detail = ""): string {
  if (status === 409) {
    if (detail === "already_open") return "esa sesión ya está abierta en la web";
    return "ya hay una sesión viva en este workspace";
  }
  if (status === 404) return "el recurso ya no existe";
  if (status === 403) {
    if (detail === "not_managed") return "esa sesión se abrió fuera de la web y no se puede cerrar desde aquí";
    return "fuera de la carpeta permitida";
  }
  if (status === 400) {
    if (detail === "session_live") return "no se puede borrar el workspace mientras haya una sesión abierta";
    return fallback || detail || "solicitud inválida";
  }
  if (status === 401) return "token rechazado — vuelve a autenticarte";
  const extra = detail ? `: ${detail}` : "";
  return `${fallback}${extra} (http ${status})`;
}

/** Extrae el campo `error` textual de un cuerpo JSON si está presente. */
export function errorFieldFromBody(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const value = (body as { error?: unknown }).error;
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Lee el cuerpo de una respuesta fallida y devuelve un mensaje legible para
 * mostrar inline (`role="alert"`), sin lanzar si el cuerpo no es JSON.
 */
export async function readCallFailure(response: Response, fallback: string): Promise<string> {
  let detail = "";
  try {
    detail = errorFieldFromBody(await response.json());
  } catch {
    // El cuerpo no era JSON: queda el respaldo.
  }
  return describeCallFailure(response.status, fallback, detail);
}
