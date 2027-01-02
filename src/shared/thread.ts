import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export interface ThreadImage {
  mediaType: string;
  data: string;
}

export interface ThreadCommand {
  label?: string;
  status?: string;
  exitCode?: number;
  outputPath?: string;
  command?: string;
}

export interface ThreadTool {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  output?: string;
  isError?: boolean;
  images?: ThreadImage[];
}

export interface ThreadTodo {
  id: number;
  title: string;
  status: "pending" | "in_progress" | "blocked" | "done" | "dropped" | string;
  note?: string;
}

export interface ThreadEntryUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}

export interface ThreadEntry {
  id: string;
  timestamp: string;
  role: "user" | "assistant" | "note" | "command";
  text: string;
  thinking?: string;
  images?: ThreadImage[];
  command?: ThreadCommand;
  tools?: ThreadTool[];
  /** Token usage of this assistant turn, when the transcript recorded it. */
  usage?: ThreadEntryUsage;
  /** Model that produced an assistant turn, when recorded. */
  model?: string;
}

function extractThreadUsage(raw: unknown): ThreadEntryUsage | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const num = (key: string): number => {
    const value = record[key];
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
  };
  const usage: ThreadEntryUsage = {
    input: num("input"),
    output: num("output"),
    cacheRead: num("cacheRead"),
    cacheWrite: num("cacheWrite"),
    totalTokens: num("totalTokens")
  };
  return usage.totalTokens > 0 || usage.input > 0 || usage.output > 0 ? usage : undefined;
}

/** How many trailing entries a single /thread answer carries at most. */
const MAX_ENTRIES = 200;

interface ParsedThreadCache {
  mtimeMs: number;
  size: number;
  ino: number;
  /** Byte offset already parsed (ends on a newline boundary when complete). */
  parsedOffset: number;
  /** Up to 64 bytes immediately preceding `parsedOffset` to detect in-place overwrites. */
  tailSignature: Buffer;
  entries: ThreadEntry[];
  toolsById: Map<string, ThreadTool>;
  todos: ThreadTodo[];
  thinkingLevel: string | undefined;
}

// Transcripts are append-only JSONL and can be tens of MB: re-parsing the
// whole file on every /thread poll (for entries, todos, and thinking level)
// saturates the single-threaded daemon event loop. One unified cache per file
// serves all three readers and incrementally parses only appended bytes.
const threadCache = new Map<string, ParsedThreadCache>();
const MAX_CACHED_THREADS = 64;
/** Entries kept per cached transcript: enough for since-cursors and the 200-entry tail. */
const MAX_CACHED_ENTRIES = 1000;
const TAIL_SIGNATURE_BYTES = 64;

const transcriptPathCache = new Map<string, string>();
const MAX_CACHED_PATHS = 256;

const DAEMON_PREFIX_PATTERN = /^Session message from pi-sync-daemon(?:\s*\([^)]*\))?:\s*/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDaemonSender(details: unknown): boolean {
  if (!isRecord(details)) return false;
  const direct = details.sender ?? details.senderSessionId;
  if (typeof direct === "string" && direct.toLowerCase().includes("pi-sync-daemon")) {
    return true;
  }
  if (isRecord(details.gentleAgents)) {
    const ga = details.gentleAgents;
    const nested = ga.sender ?? ga.senderSessionId;
    if (typeof nested === "string" && nested.toLowerCase().includes("pi-sync-daemon")) {
      return true;
    }
  }
  return false;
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

const MAX_TOOL_OUTPUT_CHARS = 8000;

function blockToolCalls(content: unknown): Array<{ id: string; name: string; arguments: Record<string, unknown> }> {
  if (!Array.isArray(content)) return [];
  const calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type !== "toolCall" && block.type !== "tool_use") continue;
    const name = typeof block.name === "string" ? block.name : typeof block.toolName === "string" ? block.toolName : "";
    if (!name) continue;
    const rawArgs = block.arguments ?? block.args ?? block.input;
    const args = isRecord(rawArgs) ? rawArgs : {};
    const id = typeof block.id === "string" ? block.id : typeof block.toolCallId === "string" ? block.toolCallId : `${name}-${calls.length}`;
    calls.push({ id, name, arguments: args });
  }
  return calls;
}

function toolResultText(message: Record<string, unknown>): string {
  if (typeof message.content === "string") return message.content;
  return blockText(message.content, "text");
}

function blockImages(content: unknown): ThreadImage[] {
  if (!Array.isArray(content)) return [];
  const images: ThreadImage[] = [];
  for (const block of content) {
    if (!isRecord(block) || block.type !== "image") continue;
    const source = isRecord(block.source) ? block.source : block;
    const mediaType =
      typeof source.mimeType === "string"
        ? source.mimeType
        : typeof source.media_type === "string"
        ? source.media_type
        : "";
    const data = typeof source.data === "string" ? source.data : "";
    if (mediaType && data) images.push({ mediaType, data });
  }
  return images;
}

function stripImageTags(text: string): string {
  return text.replace(/\[Image#\d+\]\s*/g, "").trim();
}

function extractToolQuestionText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "toolCall" || block.type === "tool_use") {
      const name = block.name ?? block.toolName;
      const args = (block.arguments ?? block.args ?? block.input) as Record<string, unknown> | undefined;
      if (!args || typeof args !== "object") continue;
      if (name === "ask_user_choice" && typeof args.question === "string") {
        const options = Array.isArray(args.options)
          ? args.options
              .map((o) => (isRecord(o) ? (typeof o.label === "string" ? o.label : typeof o.description === "string" ? o.description : "") : String(o)))
              .filter(Boolean)
          : [];
        const optLines = options.map((opt) => `- ${opt}`).join("\n");
        parts.push(`**${args.question}**${optLines ? `\n\n${optLines}` : ""}`);
      } else if (name === "ask_user_question" && Array.isArray(args.questions)) {
        for (const q of args.questions as Array<Record<string, unknown>>) {
          if (!isRecord(q) || typeof q.question !== "string") continue;
          const opts = Array.isArray(q.options)
            ? q.options
                .map((o) => (isRecord(o) ? (typeof o.label === "string" ? o.label : typeof o.description === "string" ? o.description : "") : String(o)))
                .filter(Boolean)
            : [];
          const optLines = opts.map((opt) => `- ${opt}`).join("\n");
          parts.push(`**${q.question}**${optLines ? `\n\n${optLines}` : ""}`);
        }
      }
    }
  }
  return parts.join("\n\n").trim();
}

/**
 * Find the transcript of a session by its id. Supports both the standard
 * `<sessionsDir>/<project>/<timestamp>_<sessionId>.jsonl` layout and the flat
 * `<agentDir>/gentle-agents/sessions/<timestamp>_<sessionId>.jsonl` layout used
 * by delegated subagent sessions.
 */
export function findTranscript(sessionsDir: string, sessionId: string): string | null {
  const cacheKey = `${sessionsDir}\0${sessionId}`;
  const cachedPath = transcriptPathCache.get(cacheKey);
  if (cachedPath) {
    try {
      if (statSync(cachedPath).isFile()) return cachedPath;
    } catch {
      transcriptPathCache.delete(cacheKey);
    }
  }
  const remember = (found: string): string => {
    transcriptPathCache.set(cacheKey, found);
    if (transcriptPathCache.size > MAX_CACHED_PATHS) {
      const oldest = transcriptPathCache.keys().next().value;
      if (oldest !== undefined) transcriptPathCache.delete(oldest);
    }
    return found;
  };
  const dirsToScan = [sessionsDir, join(dirname(sessionsDir), "gentle-agents", "sessions")];
  for (const baseDir of dirsToScan) {
    let projects: string[];
    try {
      projects = readdirSync(baseDir);
    } catch {
      continue;
    }
    const directMatch = projects
      .filter((file) => file.endsWith(`_${sessionId}.jsonl`))
      .sort()
      .at(-1);
    if (directMatch) return remember(join(baseDir, directMatch));

    for (const project of projects) {
      const dir = join(baseDir, project);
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
      if (match) return remember(join(dir, match));
    }
  }
  return null;
}

function parseTodoSnapshot(message: Record<string, unknown>): ThreadTodo[] | null {
  if (message.role !== "toolResult" || message.toolName !== "todo" || message.isError === true) {
    return null;
  }
  const details = isRecord(message.details) ? message.details : undefined;
  if (!details) return null;
  const snapshot = isRecord(details.gentleTodo) ? details.gentleTodo : undefined;
  const source =
    snapshot && Array.isArray(snapshot.tasks)
      ? snapshot.tasks
      : Array.isArray(details.tasks)
        ? details.tasks
        : null;
  if (!source) return null;
  const parsed: ThreadTodo[] = [];
  for (const item of source) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "number" ? item.id : parsed.length + 1;
    const title =
      typeof item.title === "string"
        ? item.title
        : typeof item.subject === "string"
          ? item.subject
          : "";
    if (!title) continue;
    const status = typeof item.status === "string" ? item.status : "pending";
    if (status === "deleted") continue;
    parsed.push({
      id,
      title,
      status,
      ...(typeof item.note === "string" && item.note.length > 0 ? { note: item.note } : {})
    });
  }
  return parsed;
}

function applyTranscriptLines(
  raw: string,
  state: {
    entries: ThreadEntry[];
    toolsById: Map<string, ThreadTool>;
    todos: ThreadTodo[];
    thinkingLevel: string | undefined;
  }
): void {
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
    if (
      entry.type === "thinking_level_change" &&
      typeof entry.thinkingLevel === "string" &&
      entry.thinkingLevel.trim()
    ) {
      state.thinkingLevel = entry.thinkingLevel.trim();
      continue;
    }
    if (entry.type === "message" && isRecord(entry.message)) {
      const message = entry.message;
      const role = message.role;
      if (role === "toolResult") {
        const todoSnapshot = parseTodoSnapshot(message);
        if (todoSnapshot) state.todos = todoSnapshot;
        const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : "";
        const tool = toolCallId ? state.toolsById.get(toolCallId) : undefined;
        if (tool) {
          const rawOutput = toolResultText(message).trim();
          tool.output =
            rawOutput.length > MAX_TOOL_OUTPUT_CHARS
              ? `${rawOutput.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… (truncado)`
              : rawOutput;
          if (message.isError === true) tool.isError = true;
          const images = blockImages(message.content);
          if (images.length > 0) tool.images = images;
        }
        continue;
      }
      if (role !== "user" && role !== "assistant") continue;
      const id = typeof entry.id === "string" ? entry.id : `${state.entries.length}`;
      const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
      let text = stripImageTags(blockText(message.content, "text"));
      const thinking = role === "assistant" ? blockText(message.content, "thinking") : "";
      const images = blockImages(message.content);
      const calls = role === "assistant" ? blockToolCalls(message.content) : [];
      if (role === "assistant") {
        const qText = extractToolQuestionText(message.content);
        if (qText) {
          text = text ? `${text}\n\n${qText}` : qText;
        }
      }
      if (!text && !thinking && images.length === 0 && calls.length === 0) continue;
      const threadEntry: ThreadEntry = { id, timestamp, role, text };
      if (role === "assistant") {
        const usage = extractThreadUsage(message.usage);
        if (usage) threadEntry.usage = usage;
        if (typeof message.model === "string" && message.model.length > 0) threadEntry.model = message.model;
      }
      if (thinking) threadEntry.thinking = thinking;
      if (images.length > 0) threadEntry.images = images;
      if (calls.length > 0) {
        threadEntry.tools = calls.map((call) => {
          const tool: ThreadTool = { id: call.id, name: call.name, arguments: call.arguments };
          state.toolsById.set(call.id, tool);
          return tool;
        });
      }
      state.entries.push(threadEntry);
    } else if (entry.type === "custom_message") {
      const rawText = typeof entry.content === "string" ? entry.content : "";
      if (!rawText) continue;
      const isTransport = isDaemonSender(entry.details) || DAEMON_PREFIX_PATTERN.test(rawText);
      if (!isTransport && entry.display !== true) continue;
      if (entry.display === false) continue;
      const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
      if (isTransport) {
        const cleanText = rawText.replace(DAEMON_PREFIX_PATTERN, "");
        if (!cleanText) continue;
        state.entries.push({
          id: typeof entry.id === "string" ? entry.id : `user-${state.entries.length}`,
          timestamp,
          role: "user",
          text: cleanText
        });
      } else {
        const details = isRecord(entry.details) ? entry.details : undefined;
        const jobs = details && isRecord(details.gentleJobs) ? details.gentleJobs : undefined;
        if (jobs) {
          const commandLine = /^Command:\s*(.+)$/m.exec(rawText)?.[1]?.trim();
          const exitCode = typeof jobs.exitCode === "number" ? jobs.exitCode : undefined;
          state.entries.push({
            id: typeof entry.id === "string" ? entry.id : `command-${state.entries.length}`,
            timestamp,
            role: "command",
            text: rawText,
            command: {
              ...(typeof jobs.label === "string" ? { label: jobs.label } : {}),
              ...(typeof jobs.status === "string" ? { status: jobs.status } : {}),
              ...(exitCode !== undefined ? { exitCode } : {}),
              ...(typeof jobs.outputPath === "string" ? { outputPath: jobs.outputPath } : {}),
              ...(commandLine ? { command: commandLine } : {})
            }
          });
        } else {
          state.entries.push({
            id: typeof entry.id === "string" ? entry.id : `custom-${state.entries.length}`,
            timestamp,
            role: "note",
            text: rawText
          });
        }
      }
    }
  }
}

function trimCachedState(state: ParsedThreadCache): void {
  if (state.entries.length <= MAX_CACHED_ENTRIES) return;
  state.entries = state.entries.slice(-MAX_CACHED_ENTRIES);
  const keptTools = new Map<string, ThreadTool>();
  for (const entry of state.entries) {
    if (!entry.tools) continue;
    for (const tool of entry.tools) {
      keptTools.set(tool.id, tool);
    }
  }
  state.toolsById = keptTools;
}

function computeParsedOffset(buf: Buffer, baseOffset: number): number {
  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline === -1) return baseOffset;
  return baseOffset + lastNewline + 1;
}

function readTranscriptSnapshot(
  sessionsDir: string,
  sessionId: string
): ParsedThreadCache | null {
  const transcript = findTranscript(sessionsDir, sessionId);
  if (!transcript) return null;
  let stats: { mtimeMs: number; size: number; ino: number };
  try {
    const stat = statSync(transcript);
    stats = { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino };
  } catch {
    return null;
  }

  const cached = threadCache.get(transcript);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size && cached.ino === stats.ino) {
    return cached;
  }

  // Incremental append path: read only newly appended bytes (plus a 64-byte
  // tail signature to detect in-place overwrites that happen to grow the file).
  if (
    cached &&
    cached.ino === stats.ino &&
    stats.size > cached.size &&
    cached.parsedOffset > 0 &&
    cached.parsedOffset <= stats.size
  ) {
    const sigStart = Math.max(0, cached.parsedOffset - cached.tailSignature.length);
    const sigLen = cached.parsedOffset - sigStart;
    const readLen = stats.size - sigStart;
    let fd: number | null = null;
    try {
      fd = openSync(transcript, "r");
      const buf = Buffer.allocUnsafe(readLen);
      const bytesRead = readSync(fd, buf, 0, readLen, sigStart);
      if (bytesRead >= sigLen && buf.subarray(0, sigLen).equals(cached.tailSignature)) {
        const deltaBuf = buf.subarray(sigLen, bytesRead);
        const lastNewline = deltaBuf.lastIndexOf(0x0a);
        const completeChunk = lastNewline >= 0 ? deltaBuf.subarray(0, lastNewline + 1) : Buffer.alloc(0);
        if (completeChunk.length > 0) {
          applyTranscriptLines(completeChunk.toString("utf8"), cached);
          trimCachedState(cached);
          cached.parsedOffset = cached.parsedOffset + completeChunk.length;
          const newSigEnd = sigLen + completeChunk.length;
          cached.tailSignature = Buffer.from(buf.subarray(Math.max(0, newSigEnd - TAIL_SIGNATURE_BYTES), newSigEnd));
        }
        if (lastNewline < deltaBuf.length - 1) {
          const trailing = deltaBuf.subarray(lastNewline + 1).toString("utf8").trim();
          if (trailing) {
            try {
              JSON.parse(trailing);
              applyTranscriptLines(trailing, cached);
              trimCachedState(cached);
              cached.parsedOffset = sigStart + bytesRead;
              cached.tailSignature = Buffer.from(buf.subarray(Math.max(0, bytesRead - TAIL_SIGNATURE_BYTES), bytesRead));
            } catch {
              // Mid-write line without trailing newline: keep parsedOffset at last '\n'
              // so the next poll parses the completed line cleanly.
            }
          }
        }
        cached.mtimeMs = stats.mtimeMs;
        cached.size = stats.size;
        return cached;
      }
    } catch {
      // Fall through to full parse on any incremental read error.
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  // Full parse path (cold cache, file replaced, truncated, or overwritten in-place).
  let buf: Buffer;
  try {
    buf = readFileSync(transcript);
  } catch {
    return null;
  }
  const next: ParsedThreadCache = {
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    ino: stats.ino,
    parsedOffset: buf.length,
    tailSignature: Buffer.from(buf.subarray(Math.max(0, buf.length - TAIL_SIGNATURE_BYTES), buf.length)),
    entries: [],
    toolsById: new Map(),
    todos: [],
    thinkingLevel: undefined
  };
  applyTranscriptLines(buf.toString("utf8"), next);
  trimCachedState(next);
  // If the file ends with an incomplete non-JSON line, keep parsedOffset at the
  // last newline so the next append completes it cleanly.
  const lastNlOffset = computeParsedOffset(buf, 0);
  if (lastNlOffset < buf.length) {
    const tail = buf.subarray(lastNlOffset).toString("utf8").trim();
    if (tail) {
      try {
        JSON.parse(tail);
      } catch {
        next.parsedOffset = lastNlOffset;
        next.tailSignature = Buffer.from(
          buf.subarray(Math.max(0, lastNlOffset - TAIL_SIGNATURE_BYTES), lastNlOffset)
        );
      }
    }
  }
  threadCache.set(transcript, next);
  if (threadCache.size > MAX_CACHED_THREADS) {
    const oldest = threadCache.keys().next().value;
    if (oldest !== undefined) threadCache.delete(oldest);
  }
  return next;
}

/**
 * Read the latest `thinking_level_change` entry from a session transcript, if any.
 */
export function readLatestThinkingLevel(sessionsDir: string, sessionId: string): string | undefined {
  return readTranscriptSnapshot(sessionsDir, sessionId)?.thinkingLevel;
}

/**
 * Read every user prompt text in a transcript without the trailing 200-entry
 * UI window or 1 MB head cap. Used once on session_start to tell whether a
 * stored title was auto-derived from an earlier prompt in a long session.
 */
export function readTranscriptUserPrompts(sessionsDir: string, sessionId: string): string[] {
  const transcript = findTranscript(sessionsDir, sessionId);
  if (!transcript) return [];
  let raw: string;
  try {
    raw = readFileSync(transcript, "utf8");
  } catch {
    return [];
  }
  const prompts: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line || (!line.includes('"user"') && !line.includes('"custom_message"'))) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;
    if (entry.type === "message" && isRecord(entry.message) && entry.message.role === "user") {
      const text =
        typeof entry.message.content === "string"
          ? stripImageTags(entry.message.content)
          : stripImageTags(blockText(entry.message.content, "text"));
      if (text) prompts.push(text);
    } else if (entry.type === "custom_message") {
      const rawText = typeof entry.content === "string" ? entry.content : "";
      if (!rawText || entry.display === false) continue;
      if (!isDaemonSender(entry.details) && !DAEMON_PREFIX_PATTERN.test(rawText)) continue;
      const cleanText = rawText.replace(DAEMON_PREFIX_PATTERN, "").trim();
      if (cleanText) prompts.push(cleanText);
    }
  }
  return prompts;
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
  const snapshot = readTranscriptSnapshot(sessionsDir, sessionId);
  if (!snapshot) return null;
  const entries = since
    ? snapshot.entries.filter((entry) => entry.timestamp > since)
    : snapshot.entries;
  return entries.slice(-MAX_ENTRIES);
}

/**
 * Head-only parse for previews/titles: reads at most the first `maxBytes`
 * of the transcript file (never the whole file) and parses that chunk.
 * A line cut mid-way simply fails JSON.parse and is skipped, like corrupt
 * lines elsewhere in the format.
 */
export function readHeadEntries(filePath: string, maxBytes = 1024 * 1024): ThreadEntry[] {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return [];
  }
  try {
    const buffer = Buffer.alloc(maxBytes);
    const read = readSync(fd, buffer, 0, maxBytes, 0);
    return parseThreadEntries(buffer.toString("utf8", 0, read));
  } catch {
    return [];
  } finally {
    closeSync(fd);
  }
}

function parseThreadEntries(raw: string): ThreadEntry[] {
  const state = {
    entries: [] as ThreadEntry[],
    toolsById: new Map<string, ThreadTool>(),
    todos: [] as ThreadTodo[],
    thinkingLevel: undefined as string | undefined
  };
  applyTranscriptLines(raw, state);
  return state.entries;
}

/**
 * The latest todo list kept by the agent: the last successful `todo` tool
 * result on the transcript carries the full snapshot under details.gentleTodo
 * (the old rpiv-todo shape uses details.tasks + nextId).
 */
export function readTodoState(sessionsDir: string, sessionId: string): ThreadTodo[] {
  return readTranscriptSnapshot(sessionsDir, sessionId)?.todos ?? [];
}
