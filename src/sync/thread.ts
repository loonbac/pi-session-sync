import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface ThreadEntry {
  id: string;
  timestamp: string;
  role: "user" | "assistant" | "note";
  text: string;
  thinking?: string;
}

/** How many trailing entries a single /thread answer carries at most. */
const MAX_ENTRIES = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function blockText(content: unknown, blockType: string): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block.type === blockType && typeof block[blockType === "thinking" ? "thinking" : "text"] === "string") {
      parts.push(block[blockType === "thinking" ? "thinking" : "text"] as string);
    }
  }
  return parts.join("");
}

/**
 * Find the transcript of a session by its id. Layout on disk is
 * `<sessionsDir>/<project>/<timestamp>_<sessionId>.jsonl`.
 */
export function findTranscript(sessionsDir: string, sessionId: string): string | null {
  let projects: string[];
  try {
    projects = readdirSync(sessionsDir);
  } catch {
    return null;
  }
  for (const project of projects) {
    const dir = join(sessionsDir, project);
    let files: string[];
    try {
      if (!statSync(dir).isDirectory()) continue;
      files = readdirSync(dir);
    } catch {
      continue;
    }
    const match = files
      .filter((file) => file.endsWith(`_${sessionId}.jsonl`))
      .sort()
      .at(-1);
    if (match) return join(dir, match);
  }
  return null;
}

/**
 * Read the user-visible thread of a session: user and assistant messages with
 * their text, assistant thinking when present, and daemon notes addressed to
 * the user. System prompts and internal noise never leave the machine.
 */
export function readThreadEntries(
  sessionsDir: string,
  sessionId: string,
  since?: string
): ThreadEntry[] | null {
  const transcript = findTranscript(sessionsDir, sessionId);
  if (!transcript) return null;
  let raw: string;
  try {
    raw = readFileSync(transcript, "utf8");
  } catch {
    return null;
  }
  const entries: ThreadEntry[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;
    if (entry.type === "message" && isRecord(entry.message)) {
      const message = entry.message;
      const role = message.role;
      if (role !== "user" && role !== "assistant") continue;
      const id = typeof entry.id === "string" ? entry.id : `${entries.length}`;
      const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
      if (since && timestamp <= since) continue;
      const text = blockText(message.content, "text");
      const thinking = role === "assistant" ? blockText(message.content, "thinking") : "";
      if (!text && !thinking) continue;
      const threadEntry: ThreadEntry = { id, timestamp, role, text };
      if (thinking) threadEntry.thinking = thinking;
      entries.push(threadEntry);
    } else if (entry.type === "custom_message" && entry.display === true) {
      const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
      if (since && timestamp <= since) continue;
      const text = typeof entry.content === "string" ? entry.content : "";
      if (!text) continue;
      entries.push({
        id: typeof entry.id === "string" ? entry.id : `custom-${entries.length}`,
        timestamp,
        role: "note",
        text
      });
    }
  }
  return entries.slice(-MAX_ENTRIES);
}
