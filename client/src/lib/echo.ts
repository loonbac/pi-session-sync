/**
 * Optimistic echo of your own sent messages.
 *
 * The server thread only carries your text once the session transcripts
 * it, so the chat keeps your message locally until the server confirms
 * the same text. Same text sent twice keeps two echoes; each retires
 * when the server first shows it.
 */

export interface LocalEcho {
  id: string;
  text: string;
}

/** Drop echoes the server thread already confirms, keep the rest in order. */
export function pruneEchoes(serverUserTexts: Set<string>, echoes: LocalEcho[]): LocalEcho[] {
  const remaining = new Set(serverUserTexts);
  return echoes.filter((echo) => {
    if (remaining.has(echo.text)) {
      remaining.delete(echo.text);
      return false;
    }
    return true;
  });
}
