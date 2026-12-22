import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { SubagentStatus, SubagentSummary } from "../shared/types.js";

/**
 * Statuses that mean a subagent this machine launched is still alive.
 *
 * Read from the task records the orchestrator writes, never guessed: anything
 * else finished, failed, or was cancelled, and counting it would report work
 * that no longer runs.
 */
const LIVE_SUBAGENT_STATUSES: ReadonlySet<string> = new Set(["running", "queued", "starting"]);

const KNOWN_SUBAGENT_STATUSES: ReadonlySet<SubagentStatus> = new Set([
  "starting",
  "queued",
  "running",
  "completed",
  "failed",
  "timed_out",
  "cancelled",
  "unknown"
]);

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const MAX_SUMMARY_CHARS = 280;

export interface ListSubagentsOptions {
  /** Maximum number of subagent records returned (clamped 1..100, default 30). */
  limit?: number;
  /** When set, return only subagents belonging to this parent session. */
  parentSessionId?: string;
  /** When true, return only live subagents (starting, queued, running). */
  activeOnly?: boolean;
  /** Maximum number of newest task files inspected by mtime. */
  maxScan?: number;
}

function normalizeStatus(raw: unknown): SubagentStatus {
  if (typeof raw === "string" && KNOWN_SUBAGENT_STATUSES.has(raw as SubagentStatus)) {
    return raw as SubagentStatus;
  }
  return "unknown";
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function truncateSummary(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (normalized.length <= MAX_SUMMARY_CHARS) return normalized;
  return `${normalized.slice(0, MAX_SUMMARY_CHARS).trimEnd()}…`;
}

function pickSummary(status: SubagentStatus, task: Record<string, unknown>): string | undefined {
  const lastStep = nonEmptyString(task.lastStep);
  const error = nonEmptyString(task.error);
  const result = nonEmptyString(task.result);
  let chosen: string | undefined;
  switch (status) {
    case "starting":
    case "queued":
    case "running":
      chosen = lastStep;
      break;
    case "failed":
    case "timed_out":
    case "cancelled":
      chosen = error ?? lastStep;
      break;
    case "completed":
      chosen = result ?? lastStep;
      break;
    case "unknown":
      chosen = lastStep ?? error ?? result;
      break;
  }
  return chosen ? truncateSummary(chosen) : undefined;
}

/** Where this machine keeps its subagent records. */
export function defaultSubagentTasksDirectory(home: string = homedir()): string {
  return join(home, ".pi", "agent", "gentle-agents", "tasks");
}

/**
 * How many subagents are running right now, or 0 when there is no evidence.
 *
 * Zero is the honest answer for a missing directory, an unreadable record, or
 * a finished subagent: no evidence never becomes a subagent by accident.
 */
export function liveSubagentCount(tasksDirectory: string = defaultSubagentTasksDirectory()): number {
  if (!existsSync(tasksDirectory)) return 0;
  let files: string[];
  try {
    files = readdirSync(tasksDirectory);
  } catch {
    return 0;
  }
  let live = 0;
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(tasksDirectory, file), "utf8")) as {
        task?: { status?: unknown };
      };
      const status = parsed?.task?.status;
      if (typeof status === "string" && LIVE_SUBAGENT_STATUSES.has(status)) live += 1;
    } catch {
      // A partially written record is not evidence of a subagent.
    }
  }
  return live;
}

/**
 * Read bounded subagent summaries ordered live-first, then newest activity.
 *
 * Files are sorted by mtime first and only the newest slice is parsed, so a
 * directory with hundreds of multi-megabyte transcripts stays fast. Prompts,
 * cwds, session paths, and full thread dumps never leave the machine.
 */
export function listSubagents(
  tasksDirectory: string = defaultSubagentTasksDirectory(),
  options: ListSubagentsOptions = {}
): SubagentSummary[] {
  if (!existsSync(tasksDirectory)) return [];
  let files: string[];
  try {
    files = readdirSync(tasksDirectory);
  } catch {
    return [];
  }

  const rawLimit = finiteNumber(options.limit);
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit ?? DEFAULT_LIMIT)));
  const maxScan = Math.max(limit, Math.floor(finiteNumber(options.maxScan) ?? Math.max(limit * 2, 60)));
  const parentFilter = nonEmptyString(options.parentSessionId);

  const candidates: Array<{ path: string; file: string; mtimeMs: number }> = [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const fullPath = join(tasksDirectory, file);
    try {
      candidates.push({ path: fullPath, file, mtimeMs: statSync(fullPath).mtimeMs });
    } catch {
      // Disappeared or unreadable between readdir and stat.
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const entries: Array<{ item: SubagentSummary; sortAt: number; live: boolean }> = [];
  for (const candidate of candidates.slice(0, maxScan)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(candidate.path, "utf8"));
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const task = (parsed as { task?: unknown }).task;
    if (typeof task !== "object" || task === null) continue;
    const record = task as Record<string, unknown>;

    const parentSessionId = nonEmptyString(record.parentSessionId);
    if (parentFilter && parentSessionId !== parentFilter) continue;

    const status = normalizeStatus(record.status);
    const live = LIVE_SUBAGENT_STATUSES.has(status);
    if (options.activeOnly && !live) continue;
    const id = nonEmptyString(record.id) ?? basename(candidate.file, ".json");
    const agent = nonEmptyString(record.agent) ?? "subagent";
    const label = nonEmptyString(record.explicitLabel) ?? nonEmptyString(record.label) ?? agent;
    const model = nonEmptyString(record.model);
    const startedAt = finiteNumber(record.startedAt) ?? finiteNumber(record.createdAt);
    const endedAt = finiteNumber(record.endedAt);
    const lastActivityAt = finiteNumber(record.lastActivityAt);
    const turns = finiteNumber(record.turns);
    const toolCalls = finiteNumber(record.toolCalls);
    const summary = pickSummary(status, record);

    const item: SubagentSummary = {
      id,
      agent,
      label,
      status,
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(model ? { model } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(endedAt !== undefined ? { endedAt } : {}),
      ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
      ...(turns !== undefined ? { turns } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      ...(summary ? { summary } : {})
    };
    const sortAt = live
      ? (lastActivityAt ?? startedAt ?? candidate.mtimeMs)
      : (endedAt ?? lastActivityAt ?? startedAt ?? candidate.mtimeMs);
    entries.push({ item, sortAt, live });
  }

  entries.sort((a, b) => {
    if (a.live !== b.live) return a.live ? -1 : 1;
    return b.sortAt - a.sortAt;
  });

  return entries.slice(0, limit).map((entry) => entry.item);
}
