export const BOT_ICON_PALETTE = [
  "#2563eb", // blue
  "#7c3aed", // violet
  "#db2777", // pink
  "#059669", // emerald
  "#d97706", // amber
  "#0891b2", // cyan
  "#dc2626", // red
  "#4f46e5", // indigo
  "#65a30d", // lime
  "#ea580c", // orange
  "#9333ea", // purple
  "#0d9488", // teal
] as const;

const PALETTE_SET: ReadonlySet<string> = new Set(BOT_ICON_PALETTE);
const STORAGE_KEY = "piBotColors";

/**
 * Reconcile the sessionId -> color map against currently open sessions.
 *
 * Keeps existing assignments untouched while a session stays open, prunes
 * closed sessions immediately, and assigns a random unused palette color
 * (falling back to the full palette when more than 12 sessions are open).
 */
export function reconcileBotColors(
  previous: Record<string, string>,
  openSessionIds: Iterable<string>,
  random: () => number = Math.random
): Record<string, string> {
  const openIds = Array.from(new Set(openSessionIds));
  const next: Record<string, string> = {};
  const used = new Set<string>();

  for (const id of openIds) {
    const existing = previous[id];
    if (typeof existing === "string" && PALETTE_SET.has(existing)) {
      next[id] = existing;
      used.add(existing);
    }
  }

  for (const id of openIds) {
    if (next[id]) continue;
    const available = BOT_ICON_PALETTE.filter((color) => !used.has(color));
    const pool = available.length > 0 ? available : BOT_ICON_PALETTE;
    const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
    const chosen = pool[index];
    next[id] = chosen;
    used.add(chosen);
  }

  return next;
}

export function botColorsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function loadStoredBotColors(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const clean: Record<string, string> = {};
    for (const [id, color] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof color === "string" && PALETTE_SET.has(color)) {
        clean[id] = color;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveStoredBotColors(colors: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(colors));
  } catch {
    // Storage may be unavailable in restricted contexts; in-memory state still works.
  }
}
