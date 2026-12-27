export type PromptToken = {
  kind: "at" | "slash";
  query: string;
  start: number;
};

/**
 * Extracts a trailing `@query` or `/query` token being typed at the end of the
 * draft so the composer can open the matching inline popover.
 */
export function parsePromptToken(draft: string): PromptToken | null {
  const match = /(^|\s)([@/])([\w./-]*)$/.exec(draft);
  if (!match) return null;
  return {
    kind: match[2] === "@" ? "at" : "slash",
    query: match[3].toLowerCase(),
    start: match.index + match[1].length
  };
}

/**
 * Replaces the active `@query` or `/query` token with the chosen insertion and
 * a trailing space, keeping any earlier draft text untouched.
 */
export function replacePromptToken(
  draft: string,
  token: Pick<PromptToken, "start"> | null,
  insertion: string
): string {
  if (!token) {
    const trimmed = draft.trimEnd();
    return trimmed ? `${trimmed} ${insertion} ` : `${insertion} `;
  }
  return `${draft.slice(0, token.start)}${insertion} `;
}
