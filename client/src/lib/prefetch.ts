/**
 * Idle prefetch of session threads.
 * Warms the HTTP cache for sessions the user has not opened yet; never
 * changes visible state. Failures are swallowed by design.
 */

export interface PrefetchConnection {
  saveData?: boolean;
  effectiveType?: string;
}

/** Data-saver or 2g-class links never prefetch; unknown links proceed. */
export function shouldPrefetchConnection(conn?: PrefetchConnection): boolean {
  if (!conn) return true;
  if (conn.saveData === true) return false;
  if (conn.effectiveType === "2g" || conn.effectiveType === "slow-2g") return false;
  return true;
}

/** Up to `limit` ids excluding the open chat, in list order. */
export function pickPrefetchIds(allIds: string[], openId: string | null, limit = 3): string[] {
  return allIds.filter((id) => id !== openId).slice(0, limit);
}

/**
 * Fetch each id in order with `fetcher`, swallowing every failure so the
 * list never shows an error for a session the user did not open.
 */
export async function prefetchThreads(
  fetcher: (id: string) => Promise<unknown>,
  ids: string[],
  limit = 3
): Promise<void> {
  for (const id of ids.slice(0, limit)) {
    try {
      await fetcher(id);
    } catch {
      // Intencional: calentar caché nunca rompe la lista.
    }
  }
}
