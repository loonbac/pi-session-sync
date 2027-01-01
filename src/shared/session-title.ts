/**
 * Shared session-title derivation used by the extension (auto-naming a live
 * session from its first prompt) and by the daemon (naming resumable
 * transcripts in the Reanudar list), so both surfaces call a session by the
 * same title.
 */
export const MAX_DERIVED_TITLE_CHARS = 32;

const TRIVIAL_GREETING_RE =
  /^(?:hola|hi|hey|hello|buenas|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|ok|okay|si|s[ií]|dale|listo)[!?.…]*$/i;

/**
 * Removes transport wrappers pi-sync puts around delivered messages
 * (pi-sync-daemon correlation prefix, [Peer message ...] header, image tags)
 * and returns the first non-empty line with runs of whitespace collapsed.
 */
export function cleanPreviewText(rawText: string): string {
  const cleaned = rawText
    .replace(/^\s*<skill\b[^>]*>[\s\S]*?<\/skill>\s*/i, "")
    .replace(/^\s*Session message from pi-sync-daemon\s*\(correlation [^)]+\):\s*/i, "")
    .replace(/\[Peer message from [^\]]+\]\s*/gi, "")
    .replace(/\[Image#\d+\]\s*/gi, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  const firstLine = cleaned
    .split("\n")
    .map((line) => line.replace(/^[#>*\-\s`]+/, "").trim())
    .find((line) => line.length > 0);
  return firstLine ? firstLine.replace(/\s+/g, " ").trim() : "";
}

const LEADING_FILLERS = [
  /^(?:por favor[\s,]+)/i,
  /^(?:quiero que\s+)/i,
  /^(?:necesito que\s+)/i,
  /^(?:me gustaría que\s+)/i,
  /^(?:quisiera que\s+)/i,
  /^(?:puedes\s+)/i,
  /^(?:podrías\s+)/i,
  /^(?:please\s+)/i,
  /^(?:can you\s+)/i,
  /^(?:i (?:want|need) you to\s+)/i
];

function stripLeadingFillers(text: string): string {
  let cleaned = text;
  let previous = "";
  while (cleaned !== previous) {
    previous = cleaned;
    for (const filler of LEADING_FILLERS) cleaned = cleaned.replace(filler, "").trimStart();
  }
  return cleaned;
}

/**
 * True when a stored session name was auto-derived by us from the first
 * substantive prompt — either it equals today's derivation, or it is a
 * truncation (prefix) of that prompt (with or without leading fillers)
 * produced by an older derivation rule. User-chosen names do not look like
 * the start of the first prompt.
 */
export function titleLooksAutoDerived(storedName: string, firstSubstantiveText: string): boolean {
  const stored = storedName.trim();
  if (!stored || stored.toLowerCase() === "unnamed") return false;
  if (deriveSessionTitle(firstSubstantiveText) === stored) return true;
  const storedCore = stored.replace(/…$/, "").trim().toLowerCase();
  const cleaned = cleanPreviewText(firstSubstantiveText).toLowerCase();
  if (storedCore.length < 8 || cleaned.length === 0) return false;
  return cleaned.startsWith(storedCore) || stripLeadingFillers(cleaned).startsWith(storedCore);
}

/**
 * Derives a short, readable session title from a user's first substantive prompt
 * so multiple sessions in the same workspace are immediately distinguishable.
 * Returns null for empty prompts, bare slash commands, system notices, or
 * trivial one-word greetings.
 */
export function deriveSessionTitle(rawPrompt: string): string | null {
  if (/^\s*\[System-generated\b/i.test(rawPrompt)) {
    return null;
  }
  let cleaned = cleanPreviewText(rawPrompt);
  if (!cleaned || /^\/[a-z0-9:_-]+(?:\s+.*)?$/i.test(cleaned)) {
    return null;
  }
  // Strip leading filler ("quiero que…", "por favor", "can you…") and cap at
  // five words so the fallback title reads like a name, not a sentence fragment.
  cleaned = stripLeadingFillers(cleaned);
  if (!cleaned || cleaned.length < 2 || TRIVIAL_GREETING_RE.test(cleaned)) return null;
  // Topic extraction: drop a leading verb chunk when the next word is a
  // conjunction/article ("revises cuando sale una…", "arreglar el…"), then
  // leading conjunctions/articles, so the fallback names the topic instead
  // of echoing the request's verb phrase.
  const CONJUNCTIONS = new Set(["que", "cuando", "cuándo", "si", "sí", "para", "porque", "por", "como", "cómo"]);
  const ARTICLES = new Set(["el", "la", "los", "las", "un", "una", "unos", "unas", "the", "a", "an"]);
  const bare = (word: string): string => word.toLowerCase().replace(/[^a-záéíóúñ0-9]/gi, "");
  let words = cleaned.split(" ");
  const GREETINGS = new Set(["hola", "hi", "hey", "hello", "buenas", "bueno"]);
  while (words.length > 3 && GREETINGS.has(bare(words[0] ?? ""))) {
    words = words.slice(1);
  }
  for (let drops = 0; drops < 3 && words.length > 2; drops++) {
    const second = bare(words[1] ?? "");
    if (!CONJUNCTIONS.has(second) && !ARTICLES.has(second)) break;
    words = words.slice(1);
  }
  while (words.length > 2 && (CONJUNCTIONS.has(bare(words[0])) || ARTICLES.has(bare(words[0])))) {
    words = words.slice(1);
  }
  if (words.length > 5) words = words.slice(0, 5);
  const TRAILING = new Set([
    ...CONJUNCTIONS,
    ...ARTICLES,
    "y", "e", "o", "con", "de", "en",
    "a", "ante", "bajo", "cabe", "contra", "desde", "entre", "hacia", "hasta", "según", "segun", "sin", "sobre", "tras"
  ]);
  while (words.length > 2 && TRAILING.has(bare(words[words.length - 1]))) {
    words = words.slice(0, -1);
  }
  cleaned = words.join(" ");
  if (cleaned.length < 2) return null;
  const capitalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  if (capitalized.length <= MAX_DERIVED_TITLE_CHARS) return capitalized;
  const slice = capitalized.slice(0, MAX_DERIVED_TITLE_CHARS - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= 16 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}
