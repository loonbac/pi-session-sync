import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Statuses that mean a subagent this machine launched is still alive.
 *
 * Read from the task records the orchestrator writes, never guessed: anything
 * else finished, failed, or was cancelled, and counting it would report work
 * that no longer runs.
 */
const LIVE_SUBAGENT_STATUSES: ReadonlySet<string> = new Set(["running", "queued", "starting"]);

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
