/**
 * Explorador de carpetas del host del daemon (S3 de
 * odd/tasks/pi-session-manager.md). Aquí vive solo la lógica pura: qué
 * entradas se muestran, cómo se navega al padre y si la carpeta actual es un
 * repo git elegible. Las llamadas HTTP viven en `WorkspacePicker.tsx`.
 */

export interface FolderEntry {
  name: string;
  path: string;
  isGit: boolean;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  entries: FolderEntry[];
  /**
   * Marca opcional de que la propia carpeta listada es un repo git. El
   * contrato de `GET /folders` marca `isGit` en cada entrada hija; el picker
   * además recuerda esa marca al navegar para saber si la carpeta actual lo es.
   */
  isGit?: boolean;
}

/**
 * Normaliza la ruta recibida del daemon: conserva la raíz `/` y quita las
 * barras finales sobrantes. Devuelve `""` para valores no textuales.
 */
export function normalizeFolderPath(path: string): string {
  const trimmed = (path ?? "").trim();
  if (!trimmed) return "";
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

/** Etiqueta visible para una ruta: la última porción no vacía, o la raíz. */
export function folderLabel(path: string): string {
  const normalized = normalizeFolderPath(path);
  if (!normalized) return "";
  if (normalized === "/") return "/";
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "/";
}

/**
 * El nombre del workspace guardado a partir de la ruta elegida. Es el
 * nombre de la carpeta, nunca una ruta completa.
 */
export function workspaceNameFromPath(path: string): string {
  return folderLabel(path);
}

/**
 * Listado seguro: acepta la respuesta cruda del daemon y deja solo entradas
 * con nombre y ruta, normalizando la ruta de cada una.
 */
export function normalizeFolderListing(raw: Partial<FolderListing> | null | undefined): FolderListing {
  const path = typeof raw?.path === "string" ? normalizeFolderPath(raw.path) : "";
  const parent =
    typeof raw?.parent === "string" && raw.parent.trim() !== ""
      ? normalizeFolderPath(raw.parent)
      : null;
  const entries: FolderEntry[] = Array.isArray(raw?.entries)
    ? raw!.entries
        .filter(
          (entry): entry is FolderEntry =>
            Boolean(entry) && typeof entry.name === "string" && typeof entry.path === "string"
        )
        .map((entry) => ({
          name: entry.name,
          path: normalizeFolderPath(entry.path),
          isGit: entry.isGit === true
        }))
    : [];
  return raw?.isGit === true ? { path, parent, entries, isGit: true } : { path, parent, entries };
}

/**
 * Acumula en un mapa `ruta -> isGit` las marcas de las entradas listadas,
 * para recordar si una carpeta es repo git cuando se entra en ella o cuando
 * se vuelve a su padre.
 */
export function rememberGitFlags(
  previous: Readonly<Record<string, boolean>>,
  entries: readonly FolderEntry[]
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...previous };
  for (const entry of entries) {
    const key = normalizeFolderPath(entry.path);
    if (key) next[key] = entry.isGit === true;
  }
  return next;
}

/**
 * Decide si la carpeta actual es un repo git: vale la marca propia del
 * listado (`listing.isGit`), o la recordada al listar su padre, o —si la
 * carpeta actual coincide con una entrada de su propio listado— la de esa
 * entrada. Sin evidencia, no es elegible.
 */
export function isCurrentFolderGit(
  listing: FolderListing | null,
  knownGitFlags: Readonly<Record<string, boolean>> = {}
): boolean {
  if (!listing) return false;
  const current = normalizeFolderPath(listing.path);
  if (!current) return false;
  if (listing.isGit === true) return true;
  const remembered = knownGitFlags[current];
  if (typeof remembered === "boolean") return remembered;
  const selfEntry = listing.entries.find(
    (entry) => normalizeFolderPath(entry.path) === current
  );
  return selfEntry?.isGit === true;
}

/**
 * Navegación a la carpeta padre: devuelve el `parent` del listado cuando
 * existe; si no hay padre (raíz de la raíz permitida) devuelve `null`.
 */
export function parentFolderPath(listing: FolderListing | null): string | null {
  if (!listing || !listing.parent) return null;
  return normalizeFolderPath(listing.parent) || null;
}

/**
 * Construye la URL de listado para `GET ./folders`. Sin ruta no manda
 * `path`: el daemon arranca desde su raíz configurada.
 */
export function foldersUrl(path: string | null | undefined): string {
  const normalized = path ? normalizeFolderPath(path) : "";
  if (!normalized) return "./folders";
  const params = new URLSearchParams({ path: normalized });
  return `./folders?${params.toString()}`;
}
