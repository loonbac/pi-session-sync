/**
 * Optimistic echo of your own sent messages.
 *
 * The server thread only carries your text once the session transcripts
 * it, so the chat keeps your message locally until the server confirms
 * the same text. Same text sent twice keeps two echoes; each retires
 * when the server first shows it. An echo the server never confirms
 * (dropped send, clock skew) expires instead of haunting the bottom.
 */

export interface LocalEcho {
  id: string;
  text: string;
  /** Client clock at send time; echoes outlive no turn by more than this. */
  createdAt: number;
}

/** Echoes older than this are dropped even without server confirmation. */
export const ECHO_TTL_MS = 120_000;

/**
 * Drop echoes the server thread already confirms, keep the rest in order.
 * Unconfirmed echoes older than the TTL expire so a lost send never
 * leaves a ghost bubble under newer answers.
 */
export function pruneEchoes(
  serverUserTexts: Set<string>,
  echoes: LocalEcho[],
  nowMs = Date.now(),
  ttlMs = ECHO_TTL_MS
): LocalEcho[] {
  const remaining = new Set(serverUserTexts);
  return echoes.filter((echo) => {
    if (nowMs - echo.createdAt > ttlMs) return false;
    if (remaining.has(echo.text)) {
      remaining.delete(echo.text);
      return false;
    }
    return true;
  });
}
