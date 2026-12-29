/**
 * Pure chronological grouping for assistant entries in the chat thread.
 *
 * Keeps assistant messages and tool runs in strict chronological order:
 * - An assistant entry with both text and tools splits into the message first,
 *   then its tool run below it, so actions never jump above text that preceded them.
 * - Consecutive tool-only (text-free) assistant entries merge into one ToolChips
 *   block between messages.
 * - Distinct assistant messages with text stay separate so each new reply is
 *   visually clear.
 */

export interface GroupableChatEntry {
  id: string;
  timestamp?: string;
  role: "user" | "assistant" | "note" | "command";
  text: string;
  thinking?: string;
  partial?: boolean;
  images?: Array<{ mediaType: string; data: string }>;
  command?: { label?: string; status?: string; exitCode?: number; outputPath?: string; command?: string };
  tools?: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    output?: string;
    isError?: boolean;
    images?: Array<{ mediaType: string; data: string }>;
  }>;
}

export function groupAssistantEntries<T extends GroupableChatEntry>(entries: T[]): T[] {
  const grouped: T[] = [];
  const pushToolEntry = (entry: T) => {
    const last = grouped[grouped.length - 1];
    if (
      last &&
      last.role === "assistant" &&
      !last.partial &&
      !entry.partial &&
      last.text.trim().length === 0
    ) {
      const thinking = [last.thinking, entry.thinking].filter(Boolean).join("\n\n");
      const images = [...(last.images ?? []), ...(entry.images ?? [])];
      const tools = [...(last.tools ?? []), ...(entry.tools ?? [])];
      grouped[grouped.length - 1] = {
        ...last,
        thinking: thinking || undefined,
        ...(images.length > 0 ? { images } : {}),
        ...(tools.length > 0 ? { tools } : {})
      };
      return;
    }
    grouped.push(entry);
  };

  for (const entry of entries) {
    if (entry.role !== "assistant") {
      grouped.push(entry);
      continue;
    }
    const hasText = entry.text.trim().length > 0;
    const hasTools = Boolean(entry.tools && entry.tools.length > 0);
    if (hasText && hasTools) {
      const { tools, ...messagePart } = entry;
      grouped.push(messagePart as T);
      pushToolEntry({
        id: `${entry.id}-tools`,
        timestamp: entry.timestamp,
        role: "assistant",
        text: "",
        tools,
        partial: false
      } as T);
    } else if (!hasText) {
      pushToolEntry({ ...entry });
    } else {
      grouped.push({ ...entry });
    }
  }
  return grouped;
}
