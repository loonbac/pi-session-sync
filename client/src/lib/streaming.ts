/**
 * Live partial streaming and polling helpers for Contrato B.
 */

/** Standard poll interval when idle, hidden, or between turns: 2s. */
export const IDLE_POLL_INTERVAL_MS = 2000;

/** Accelerated poll interval when visible AND (session active OR partial present): 1s. */
export const ACTIVE_POLL_INTERVAL_MS = 1000;

/** Ritmo de la pieza StreamingText: 55ms por palabra. */
export const WORD_MS = 55;

/** El texto de la sesión, en palabras emitibles. */
export function textToTokens(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

/**
 * Check if session activity represents an active/working state.
 * "thinking", "tooling", "editing", "starting" represent ongoing work.
 * "idle", "blocked", "error" or empty strings are inactive.
 */
export function isSessionActive(activity: string): boolean {
  if (!activity || activity === "idle" || activity === "blocked" || activity === "error") {
    return false;
  }
  return true;
}

/**
 * Calculate the poll interval for ./thread:
 * 1s only while the document is visible AND (session activity is active OR a partial is present),
 * else 2s as today.
 */
export function getPollIntervalMs({
  visible,
  active,
  hasPartial
}: {
  visible: boolean;
  active: boolean;
  hasPartial: boolean;
}): number {
  return visible && (active || hasPartial) ? ACTIVE_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
}

/**
 * Check if a chat entry is a synthetic live partial.
 */
export function isPartialEntry(entry: { partial?: boolean }): boolean {
  return Boolean(entry && entry.partial === true);
}

/**
 * Extract active partial (if any) and committed entries from a thread response.
 * Synthetic partial entries carry `partial: true`.
 * The cursor only advances with committed entries that carry a timestamp.
 */
export function partitionThreadEntries<T extends { partial?: boolean; timestamp?: string }>(
  entries: T[]
): {
  partial: T | null;
  committed: T[];
  nextCursor?: string;
} {
  const partial = entries.find((entry) => entry.partial === true) ?? null;
  const committed = entries.filter((entry) => !entry.partial);
  const lastCommitted = committed[committed.length - 1];
  const nextCursor = lastCommitted?.timestamp;
  return { partial, committed, nextCursor };
}

/**
 * Check if prefers-reduced-motion is active in the user environment.
 * Safe to call in environments without window/matchMedia (returns false).
 */
export function shouldReduceMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
