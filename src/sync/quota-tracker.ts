import { spawn } from "node:child_process";
import type {
  ProviderQuotaState,
  QuotaBucket,
  QuotaGroup,
  QuotaSnapshot,
  QuotaWindow,
  SessionActivity,
  SessionSnapshot
} from "../shared/types.js";

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_STDOUT_BYTES = 1_048_576;
const MAX_STDERR_BYTES = 65_536;
const DEFAULT_MIN_COOLDOWN_MS = 60_000;
const DEFAULT_BASE_INTERVAL_MS = 180_000;
const DEFAULT_JITTER_MS = 10_000;
const DEFAULT_POST_TURN_DEBOUNCE_MS = 12_000;
const DEFAULT_BACKOFF_MS: readonly number[] = [120_000, 300_000, 900_000];

const ACTIVE_ACTIVITIES: ReadonlySet<SessionActivity> = new Set(["thinking", "tooling", "editing"]);

export type QuotaUsageRunner = (signal: { timeoutMs: number; maxStdoutBytes: number }) => Promise<string>;

export interface QuotaTrackerOptions {
  /** Path or name of the `agy` binary used by the default subprocess runner. */
  agyBin?: string;
  /** Optional custom runner returning raw stdout JSON from `agy /usage` (used by tests). */
  runner?: QuotaUsageRunner;
  /** Hard subprocess timeout in milliseconds. Defaults to 25s. */
  timeoutMs?: number;
  /** Maximum stdout bytes accepted from `agy`. Defaults to 1 MiB. */
  maxStdoutBytes?: number;
  /** Minimum delay between successful fetches in milliseconds (also bounds manual refresh). Defaults to 60s. */
  minCooldownMs?: number;
  /** Base periodic refresh interval while at least one SSE client is connected. Defaults to 180s. */
  baseIntervalMs?: number;
  /** Symmetric jitter (+/- ms) applied around `baseIntervalMs`. Defaults to 10s. */
  jitterMs?: number;
  /** Debounce delay after an Antigravity session finishes a turn (`active -> idle`). Defaults to 12s. */
  postTurnDebounceMs?: number;
  /** Exponential failure backoff schedule in milliseconds. Defaults to [2m, 5m, 15m]. */
  backoffMs?: readonly number[];
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Injectable RNG in [0, 1) for deterministic jitter tests. */
  random?: () => number;
  /** Injectable timer scheduler for deterministic tests. */
  setTimeoutFn?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  /** Injectable timer canceller for deterministic tests. */
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface QuotaTracker {
  getSnapshot(): QuotaSnapshot;
  refresh(): Promise<QuotaSnapshot>;
  subscribe(listener: (snapshot: QuotaSnapshot) => void): () => void;
  addSubscriber(): void;
  removeSubscriber(): void;
  observeSessions(sessions: readonly SessionSnapshot[]): void;
  dispose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeGroupIdentity(rawName: string): { id: string; label: string } {
  const trimmed = rawName.trim();
  if (/gemini/i.test(trimmed)) return { id: "gemini", label: "Gemini" };
  if (/claude|gpt/i.test(trimmed)) return { id: "claude", label: "Claude / GPT" };
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return { id: slug || "other", label: trimmed || "Other" };
}

function parseWindow(raw: unknown): QuotaWindow | null {
  if (raw === "weekly" || raw === "5h") return raw;
  return null;
}

function clampFraction(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Parses raw JSON emitted by `agy --print /usage --output-format json`.
 *
 * Rejects malformed payloads, non-SUCCESS statuses, and empty normalized group
 * lists so the caller preserves the last valid snapshot as `stale`.
 */
export function parseAgyUsage(rawJson: string): QuotaGroup[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid agy usage JSON: ${message}`);
  }
  if (!isRecord(parsed)) {
    throw new Error("Invalid agy usage payload: expected object");
  }
  if (typeof parsed.status === "string" && parsed.status.toUpperCase() !== "SUCCESS") {
    throw new Error(`agy usage command failed with status ${parsed.status}`);
  }
  const command = parsed.command;
  if (!isRecord(command)) {
    throw new Error("Invalid agy usage payload: missing command");
  }
  const data = command.data;
  if (!isRecord(data) || !Array.isArray(data.groups)) {
    throw new Error("Invalid agy usage payload: missing command.data.groups");
  }

  const groups: QuotaGroup[] = [];
  for (const rawGroup of data.groups) {
    if (!isRecord(rawGroup) || typeof rawGroup.name !== "string" || !Array.isArray(rawGroup.buckets)) {
      continue;
    }
    const { id, label } = normalizeGroupIdentity(rawGroup.name);
    const buckets: QuotaBucket[] = [];
    for (const rawBucket of rawGroup.buckets) {
      if (!isRecord(rawBucket)) continue;
      const window = parseWindow(rawBucket.window);
      if (window === null) continue;
      const rawFraction =
        typeof rawBucket.remaining_fraction === "number"
          ? rawBucket.remaining_fraction
          : typeof rawBucket.remainingFraction === "number"
            ? rawBucket.remainingFraction
            : Number.NaN;
      if (!Number.isFinite(rawFraction)) continue;
      const rawName = typeof rawBucket.name === "string" && rawBucket.name.trim() ? rawBucket.name.trim() : window;
      const rawId =
        typeof rawBucket.id === "string" && rawBucket.id.trim() ? rawBucket.id.trim() : `${id}-${window}`;
      const rawReset =
        typeof rawBucket.reset_time === "string" && rawBucket.reset_time.trim()
          ? rawBucket.reset_time.trim()
          : typeof rawBucket.resetTime === "string" && rawBucket.resetTime.trim()
            ? rawBucket.resetTime.trim()
            : undefined;
      buckets.push({
        id: rawId,
        name: rawName,
        window,
        remainingFraction: clampFraction(rawFraction),
        ...(rawReset ? { resetTime: rawReset } : {})
      });
    }
    if (buckets.length === 0) continue;
    buckets.sort((a, b) => (a.window === b.window ? 0 : a.window === "weekly" ? -1 : 1));
    groups.push({ id, label, buckets });
  }

  if (groups.length === 0) {
    throw new Error("Invalid agy usage payload: no supported quota groups found");
  }
  return groups;
}

function killProcessGroup(pid: number | undefined, fallbackKill: () => void): void {
  if (pid !== undefined && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Group may already be gone or not leader; fall through to direct kill.
    }
  }
  try {
    fallbackKill();
  } catch {
    // Already exited.
  }
}

function runAgySubprocess(agyBin: string, timeoutMs: number, maxStdoutBytes: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const child = spawn(
      agyBin,
      ["--print", "/usage", "--output-format", "json", "--print-timeout", "20s"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32"
      }
    );

    const finishError = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    const timer = setTimeout(() => {
      killProcessGroup(child.pid, () => child.kill("SIGKILL"));
      finishError(new Error(`agy usage timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdoutBytes) {
        killProcessGroup(child.pid, () => child.kill("SIGKILL"));
        finishError(new Error(`agy usage stdout exceeded ${maxStdoutBytes} bytes`));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return;
      const remaining = MAX_STDERR_BYTES - stderrBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    child.on("error", (error) => {
      finishError(new Error(`Failed to spawn ${agyBin}: ${error.message}`));
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
        const reason = signal ? `signal ${signal}` : `exit code ${String(code)}`;
        reject(new Error(`agy usage failed (${reason})${stderrText ? `: ${stderrText.slice(0, 300)}` : ""}`));
        return;
      }
      resolve(Buffer.concat(stdoutChunks).toString("utf8"));
    });
  });
}

function cloneGroups(groups: readonly QuotaGroup[]): QuotaGroup[] {
  return groups.map((group) => ({
    id: group.id,
    label: group.label,
    buckets: group.buckets.map((bucket) => ({
      id: bucket.id,
      name: bucket.name,
      window: bucket.window,
      remainingFraction: bucket.remainingFraction,
      ...(bucket.resetTime !== undefined ? { resetTime: bucket.resetTime } : {})
    }))
  }));
}

function cloneState(state: ProviderQuotaState): ProviderQuotaState {
  switch (state.kind) {
    case "idle":
      return { kind: "idle" };
    case "ok":
      return { kind: "ok", fetchedAt: state.fetchedAt, groups: cloneGroups(state.groups) };
    case "stale":
      return {
        kind: "stale",
        fetchedAt: state.fetchedAt,
        groups: cloneGroups(state.groups),
        error: state.error
      };
    case "error":
      return { kind: "error", error: state.error, attemptedAt: state.attemptedAt };
  }
}

function errorAfterFailure(prev: ProviderQuotaState, error: string, attemptedAt: number): ProviderQuotaState {
  switch (prev.kind) {
    case "ok":
    case "stale":
      return { kind: "stale", fetchedAt: prev.fetchedAt, groups: prev.groups, error };
    case "idle":
    case "error":
      return { kind: "error", error, attemptedAt };
  }
}

/**
 * Tracks Antigravity quota with single-flight deduplication, cooldown,
 * exponential failure backoff, zero-subscriber idle pause, and debounced
 * post-turn refreshes.
 */
export function createQuotaTracker(options: QuotaTrackerOptions = {}): QuotaTracker {
  const agyBin = options.agyBin?.trim() || "agy";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const minCooldownMs = options.minCooldownMs ?? DEFAULT_MIN_COOLDOWN_MS;
  const baseIntervalMs = options.baseIntervalMs ?? DEFAULT_BASE_INTERVAL_MS;
  const jitterMs = options.jitterMs ?? DEFAULT_JITTER_MS;
  const postTurnDebounceMs = options.postTurnDebounceMs ?? DEFAULT_POST_TURN_DEBOUNCE_MS;
  const backoffMs = options.backoffMs && options.backoffMs.length > 0 ? options.backoffMs : DEFAULT_BACKOFF_MS;
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? (() => Math.random());
  const setTimeoutFn = options.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((timer) => clearTimeout(timer));
  const runner: QuotaUsageRunner =
    options.runner ?? ((limits) => runAgySubprocess(agyBin, limits.timeoutMs, limits.maxStdoutBytes));

  let state: ProviderQuotaState = { kind: "idle" };
  let updatedAt = 0;
  let consecutiveFailures = 0;
  let nextEligibleAt = 0;
  let inFlight: Promise<QuotaSnapshot> | null = null;
  let subscriberCount = 0;
  let periodicTimer: ReturnType<typeof setTimeout> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const listeners = new Set<(snapshot: QuotaSnapshot) => void>();
  const lastActivityBySession = new Map<string, SessionActivity>();

  const buildSnapshot = (): QuotaSnapshot => ({
    updatedAt,
    providers: {
      antigravity: cloneState(state)
    }
  });

  const emit = (): void => {
    const snapshot = buildSnapshot();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // One misbehaving listener must not break other subscribers or the tracker.
      }
    }
  };

  const clearPeriodicTimer = (): void => {
    if (periodicTimer !== null) {
      clearTimeoutFn(periodicTimer);
      periodicTimer = null;
    }
  };

  const clearDebounceTimer = (): void => {
    if (debounceTimer !== null) {
      clearTimeoutFn(debounceTimer);
      debounceTimer = null;
    }
  };

  const nextPeriodicDelay = (): number => {
    const offset = jitterMs > 0 ? (random() * 2 - 1) * jitterMs : 0;
    return Math.max(1_000, Math.round(baseIntervalMs + offset));
  };

  const schedulePeriodic = (): void => {
    clearPeriodicTimer();
    if (disposed || subscriberCount <= 0) return;
    periodicTimer = setTimeoutFn(() => {
      periodicTimer = null;
      if (disposed || subscriberCount <= 0) return;
      void refresh().finally(() => {
        schedulePeriodic();
      });
    }, nextPeriodicDelay());
    if (typeof periodicTimer === "object" && periodicTimer !== null && "unref" in periodicTimer) {
      periodicTimer.unref?.();
    }
  };

  const scheduleDebouncedRefresh = (): void => {
    if (disposed || subscriberCount <= 0) return;
    clearDebounceTimer();
    debounceTimer = setTimeoutFn(() => {
      debounceTimer = null;
      if (disposed || subscriberCount <= 0) return;
      void refresh();
    }, postTurnDebounceMs);
    if (typeof debounceTimer === "object" && debounceTimer !== null && "unref" in debounceTimer) {
      debounceTimer.unref?.();
    }
  };

  const refresh = (): Promise<QuotaSnapshot> => {
    if (disposed) return Promise.resolve(buildSnapshot());
    if (inFlight !== null) return inFlight;

    const currentTime = now();
    if (currentTime < nextEligibleAt) {
      return Promise.resolve(buildSnapshot());
    }

    const promise = (async (): Promise<QuotaSnapshot> => {
      try {
        const raw = await runner({ timeoutMs, maxStdoutBytes });
        const groups = parseAgyUsage(raw);
        const fetchedAt = now();
        state = { kind: "ok", fetchedAt, groups };
        updatedAt = fetchedAt;
        consecutiveFailures = 0;
        nextEligibleAt = fetchedAt + minCooldownMs;
        emit();
      } catch (error) {
        const attemptedAt = now();
        const message = error instanceof Error ? error.message : String(error);
        const delayIndex = Math.min(consecutiveFailures, backoffMs.length - 1);
        const delay = backoffMs[delayIndex] ?? DEFAULT_BACKOFF_MS[0];
        consecutiveFailures += 1;
        nextEligibleAt = attemptedAt + delay;
        state = errorAfterFailure(state, message, attemptedAt);
        updatedAt = attemptedAt;
        emit();
      } finally {
        inFlight = null;
      }
      return buildSnapshot();
    })();

    inFlight = promise;
    return promise;
  };

  const addSubscriber = (): void => {
    if (disposed) return;
    const wasIdle = subscriberCount === 0;
    subscriberCount += 1;
    if (wasIdle) {
      schedulePeriodic();
      if (state.kind === "idle" || now() >= nextEligibleAt) {
        void refresh();
      }
    }
  };

  const removeSubscriber = (): void => {
    if (subscriberCount <= 0) return;
    subscriberCount -= 1;
    if (subscriberCount === 0) {
      clearPeriodicTimer();
      clearDebounceTimer();
    }
  };

  const observeSessions = (sessions: readonly SessionSnapshot[]): void => {
    if (disposed) return;
    const seen = new Set<string>();
    let shouldRefresh = false;

    for (const session of sessions) {
      if (!/antigravity/i.test(session.provider)) continue;
      seen.add(session.sessionId);
      const prev = lastActivityBySession.get(session.sessionId);
      lastActivityBySession.set(session.sessionId, session.activity);
      if (prev !== undefined && ACTIVE_ACTIVITIES.has(prev) && session.activity === "idle") {
        shouldRefresh = true;
      }
    }

    for (const sessionId of lastActivityBySession.keys()) {
      if (!seen.has(sessionId)) lastActivityBySession.delete(sessionId);
    }

    if (shouldRefresh && subscriberCount > 0) {
      scheduleDebouncedRefresh();
    }
  };

  const subscribe = (listener: (snapshot: QuotaSnapshot) => void): (() => void) => {
    if (disposed) return () => undefined;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearPeriodicTimer();
    clearDebounceTimer();
    listeners.clear();
    lastActivityBySession.clear();
  };

  return {
    getSnapshot: buildSnapshot,
    refresh,
    subscribe,
    addSubscriber,
    removeSubscriber,
    observeSessions,
    dispose
  };
}
