import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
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
const DEFAULT_HTTP_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_STDOUT_BYTES = 1_048_576;
const MAX_STDERR_BYTES = 65_536;
const DEFAULT_MIN_COOLDOWN_MS = 60_000;
const DEFAULT_BASE_INTERVAL_MS = 180_000;
const DEFAULT_JITTER_MS = 10_000;
const DEFAULT_POST_TURN_DEBOUNCE_MS = 12_000;
const DEFAULT_BACKOFF_MS: readonly number[] = [120_000, 300_000, 900_000];
const OPENCODE_GO_USAGE_ENDPOINT = "https://opencode.ai/zen/go/v1/usage";
const WORKBUDDY_METER_ENDPOINT = "https://www.workbuddy.ai/v2/billing/meter/get-user-resource";
const WORKBUDDY_ORIGIN = "https://www.workbuddy.ai";
const WORKBUDDY_PRODUCT_CODE = "p_tcaca";
const WORKBUDDY_CLIENT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const ACTIVE_ACTIVITIES: ReadonlySet<SessionActivity> = new Set(["thinking", "tooling", "editing"]);
const WINDOW_ORDER: Readonly<Record<QuotaWindow, number>> = {
  monthly: 0,
  weekly: 1,
  "5h": 2,
  pack: 3
};

export type QuotaUsageRunner = (signal: { timeoutMs: number; maxStdoutBytes: number }) => Promise<string>;

export interface QuotaTrackerOptions {
  /** Path or name of the `agy` binary used by the default Antigravity subprocess runner. */
  agyBin?: string;
  /** Optional custom runner returning raw stdout JSON from `agy /usage` (used by tests). */
  runner?: QuotaUsageRunner;
  /** Optional custom runner returning raw JSON from `GET /zen/go/v1/usage` (used by tests). */
  opencodeRunner?: QuotaUsageRunner;
  /** Optional override path to Pi's `auth.json` for OpenCode Go lookup (used by tests). */
  opencodeAuthPath?: string;
  /** Optional explicit OpenCode Go API key override (defaults to `PI_SYNC_OPENCODE_GO_KEY`, then `auth.json`). */
  opencodeApiKey?: string;
  /** Optional fetch implementation for OpenCode Go HTTP requests (used by tests). */
  opencodeFetch?: typeof fetch;
  /** Optional custom runner returning raw JSON from WorkBuddy's billing meter (used by tests). */
  workbuddyRunner?: QuotaUsageRunner;
  /** Optional override path to WorkBuddy's `.workbuddy-auth.json` (used by tests). */
  workbuddyAuthPath?: string;
  /** Optional fetch implementation for WorkBuddy HTTP requests (used by tests). */
  workbuddyFetch?: typeof fetch;
  /** Hard subprocess timeout in milliseconds. Defaults to 25s. */
  timeoutMs?: number;
  /** Maximum stdout/response bytes accepted from a usage source. Defaults to 1 MiB. */
  maxStdoutBytes?: number;
  /** Minimum delay between successful fetches in milliseconds (also bounds manual refresh). Defaults to 60s. */
  minCooldownMs?: number;
  /** Base periodic refresh interval while at least one SSE client is connected. Defaults to 180s. */
  baseIntervalMs?: number;
  /** Symmetric jitter (+/- ms) applied around `baseIntervalMs`. Defaults to 10s. */
  jitterMs?: number;
  /** Debounce delay after a matching session finishes a turn (`active -> idle`). Defaults to 12s. */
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
  if (raw === "monthly" || raw === "weekly" || raw === "5h" || raw === "pack") return raw;
  return null;
}

function clampFraction(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function sortBuckets(buckets: QuotaBucket[]): void {
  buckets.sort((a, b) => WINDOW_ORDER[a.window] - WINDOW_ORDER[b.window]);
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
      if (window === null || window === "monthly" || window === "pack") continue;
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
    sortBuckets(buckets);
    groups.push({ id, label, buckets });
  }

  if (groups.length === 0) {
    throw new Error("Invalid agy usage payload: no supported quota groups found");
  }
  return groups;
}

const OPENCODE_WINDOWS: ReadonlyArray<{
  key: "monthly" | "weekly" | "rolling";
  id: string;
  name: string;
  window: QuotaWindow;
}> = [
  { key: "monthly", id: "opencode-monthly", name: "Monthly Limit Remaining", window: "monthly" },
  { key: "weekly", id: "opencode-weekly", name: "Weekly Limit Remaining", window: "weekly" },
  { key: "rolling", id: "opencode-5h", name: "Five Hour Limit Remaining", window: "5h" }
];

/**
 * Parses raw JSON emitted by `GET https://opencode.ai/zen/go/v1/usage`.
 *
 * OpenCode Go reports **used** percentages (0..100) and marks exhausted windows
 * with `status: "rate-limited"` (0% remaining). Converts all windows to
 * `remainingFraction` in [0, 1] ordered monthly -> weekly -> 5h.
 */
export function parseOpenCodeGoUsage(rawJson: string): QuotaGroup[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid OpenCode Go usage JSON: ${message}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.usage)) {
    throw new Error("Invalid OpenCode Go usage payload: missing usage object");
  }

  const usage = parsed.usage;
  const buckets: QuotaBucket[] = [];
  for (const def of OPENCODE_WINDOWS) {
    const raw = usage[def.key];
    if (!isRecord(raw)) continue;
    const rawReset = typeof raw.resetsAt === "string" && raw.resetsAt.trim() ? raw.resetsAt.trim() : undefined;
    if (raw.status === "rate-limited") {
      buckets.push({
        id: def.id,
        name: def.name,
        window: def.window,
        remainingFraction: 0,
        ...(rawReset ? { resetTime: rawReset } : {})
      });
      continue;
    }
    if (raw.status !== "ok") continue;
    const usedPercent = typeof raw.percent === "number" ? raw.percent : Number.NaN;
    if (!Number.isFinite(usedPercent)) continue;
    buckets.push({
      id: def.id,
      name: def.name,
      window: def.window,
      remainingFraction: clampFraction(1 - usedPercent / 100),
      ...(rawReset ? { resetTime: rawReset } : {})
    });
  }

  if (buckets.length === 0) {
    throw new Error("Invalid OpenCode Go usage payload: no supported quota windows found");
  }
  sortBuckets(buckets);
  return [{ id: "opencode-go", label: "OpenCode Go", buckets }];
}

/**
 * Loads the OpenCode Go API key at runtime from `PI_SYNC_OPENCODE_GO_KEY` or
 * Pi's `auth.json` (`opencode-go` entry). Never logs or throws credential values.
 */
export async function loadOpenCodeGoKey(
  authPath = join(homedir(), ".pi", "agent", "auth.json"),
  env: NodeJS.ProcessEnv = process.env
): Promise<string | undefined> {
  const fromEnv = env.PI_SYNC_OPENCODE_GO_KEY?.trim();
  if (fromEnv) return fromEnv;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(authPath, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const entry = parsed["opencode-go"];
  if (!isRecord(entry)) return undefined;
  const raw = typeof entry.key === "string" ? entry.key : typeof entry.access === "string" ? entry.access : "";
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface WorkbuddyCredential {
  accessToken: string;
  uid?: string;
  expiresAtMs?: number;
}

/**
 * Parses WorkBuddy's billing meter payload (`data.Response.Data.Accounts[]`).
 *
 * Uses cycle counters when present (`CycleCapacitySize`/`CycleCapacityRemain`/
 * `CycleCapacityUsed`), falling back to plain `CapacitySize`/`CapacityRemain`.
 * Never invents a reset timestamp because the meter does not report one.
 */
export function parseWorkbuddyCredits(rawJson: string): QuotaGroup[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid WorkBuddy usage JSON: ${message}`);
  }
  const data = isRecord(parsed) ? parsed.data : undefined;
  const response = isRecord(data) ? data.Response : undefined;
  const inner = isRecord(response) ? response.Data : undefined;
  const accounts = isRecord(inner) ? inner.Accounts : undefined;
  if (!Array.isArray(accounts)) {
    throw new Error("Invalid WorkBuddy usage payload: missing data.Response.Data.Accounts");
  }

  const num = (obj: Record<string, unknown>, key: string): number => {
    const value = obj[key];
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  };

  const buckets: QuotaBucket[] = [];
  for (let index = 0; index < accounts.length; index += 1) {
    const account = accounts[index];
    if (!isRecord(account)) continue;
    const cycleSize = num(account, "CycleCapacitySize");
    const cycleRemaining = num(account, "CycleCapacityRemain");
    const cycleUsed = num(account, "CycleCapacityUsed");
    const useCycle = cycleSize > 0 || cycleRemaining > 0 || cycleUsed > 0;
    const remaining = Math.max(0, useCycle ? cycleRemaining : num(account, "CapacityRemain"));
    const limit = Math.max(0, cycleSize > 0 ? cycleSize : num(account, "CapacitySize"));
    const name =
      typeof account.PackageName === "string" && account.PackageName.trim()
        ? account.PackageName.trim()
        : `Pack ${index + 1}`;
    const remainingFraction = limit > 0 ? clampFraction(remaining / limit) : 0;
    buckets.push({
      id: `workbuddy-pack-${index}`,
      name,
      window: "pack",
      remainingFraction,
      remaining,
      ...(limit > 0 ? { limit } : {})
    });
  }

  if (buckets.length === 0) {
    throw new Error("Invalid WorkBuddy usage payload: no account packs found");
  }
  return [{ id: "workbuddy", label: "WorkBuddy", buckets }];
}

/**
 * Loads WorkBuddy's credential at runtime from `WORKBUDDY_AUTH_FILE` or
 * `$PI_CODING_AGENT_DIR/.workbuddy-auth.json` (default `~/.pi/agent/.workbuddy-auth.json`).
 * Supports both `{ auth, account }` and `{ version, credential }` shapes.
 * Never logs or throws credential values.
 */
export async function loadWorkbuddyAuth(
  authPath?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<WorkbuddyCredential | undefined> {
  const effectivePath =
    authPath ??
    (env.WORKBUDDY_AUTH_FILE?.trim() ||
      join(env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent"), ".workbuddy-auth.json"));
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(effectivePath, "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const nestedAuth = isRecord(parsed.auth) ? parsed.auth : undefined;
  const auth = nestedAuth ?? (isRecord(parsed.credential) ? parsed.credential : parsed);
  const rawToken = typeof auth.accessToken === "string" ? auth.accessToken.trim() : "";
  if (!rawToken) return undefined;
  const identity = isRecord(parsed.account) ? parsed.account : nestedAuth === undefined ? auth : parsed;
  const rawUid = typeof identity.uid === "string" ? identity.uid.trim() : "";
  const expiresAtMs =
    typeof auth.expiresAtMs === "number" && Number.isFinite(auth.expiresAtMs) ? auth.expiresAtMs : undefined;
  return {
    accessToken: rawToken,
    ...(rawUid ? { uid: rawUid } : {}),
    ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
  };
}

function workbuddyStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function fetchWorkbuddyUsage(
  getAuth: () => Promise<WorkbuddyCredential | undefined>,
  fetchImpl: typeof fetch,
  nowMs: number,
  timeoutMs: number,
  maxBytes: number
): Promise<string> {
  const cred = await getAuth();
  if (!cred) {
    throw new Error("WorkBuddy credential not configured");
  }
  if (cred.expiresAtMs !== undefined && cred.expiresAtMs <= nowMs) {
    throw new Error("WorkBuddy credential expired");
  }
  const nowDate = new Date(nowMs);
  const response = await fetchImpl(WORKBUDDY_METER_ENDPOINT, {
    method: "POST",
    headers: {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Origin: WORKBUDDY_ORIGIN,
      Referer: `${WORKBUDDY_ORIGIN}/`,
      "User-Agent": WORKBUDDY_CLIENT_UA,
      Authorization: `Bearer ${cred.accessToken}`,
      ...(cred.uid ? { "X-User-Id": cred.uid } : {})
    },
    body: JSON.stringify({
      PageNumber: 1,
      PageSize: 100,
      ProductCode: WORKBUDDY_PRODUCT_CODE,
      Status: [0, 3],
      PackageEndTimeRangeBegin: workbuddyStamp(nowDate),
      PackageEndTimeRangeEnd: workbuddyStamp(new Date(nowMs + 365 * 101 * 86_400_000))
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error(`WorkBuddy authorization rejected (HTTP ${response.status})`);
  }
  if (!response.ok) {
    throw new Error(`WorkBuddy billing meter returned HTTP ${response.status}`);
  }
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") > maxBytes) {
    throw new Error(`WorkBuddy usage response exceeded ${maxBytes} bytes`);
  }
  return body;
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

async function fetchOpenCodeGoUsage(
  getKey: () => Promise<string | undefined>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxBytes: number
): Promise<string> {
  const key = await getKey();
  if (!key) {
    throw new Error("OpenCode Go credential not configured");
  }
  const response = await fetchImpl(OPENCODE_GO_USAGE_ENDPOINT, {
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status === 401) {
    throw new Error("OpenCode Go authorization rejected (HTTP 401)");
  }
  if (!response.ok) {
    throw new Error(`OpenCode Go usage endpoint returned HTTP ${response.status}`);
  }
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") > maxBytes) {
    throw new Error(`OpenCode Go usage response exceeded ${maxBytes} bytes`);
  }
  return body;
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
      ...(bucket.resetTime !== undefined ? { resetTime: bucket.resetTime } : {}),
      ...(bucket.remaining !== undefined ? { remaining: bucket.remaining } : {}),
      ...(bucket.limit !== undefined ? { limit: bucket.limit } : {})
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

interface ProviderQuotaSlot {
  getState(): ProviderQuotaState;
  refresh(): Promise<void>;
  shouldRefreshOnSubscribe(): boolean;
  observeSessions(sessions: readonly SessionSnapshot[], subscribed: boolean): void;
  clearDebounce(): void;
  dispose(): void;
}

/**
 * Tracks Antigravity and OpenCode Go quotas independently with single-flight
 * deduplication, cooldown, exponential failure backoff, zero-subscriber idle
 * pause, and debounced post-turn refreshes.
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

  const antigravityRunner: QuotaUsageRunner =
    options.runner ?? ((limits) => runAgySubprocess(agyBin, limits.timeoutMs, limits.maxStdoutBytes));
  const opencodeFetchImpl = options.opencodeFetch ?? fetch;
  const opencodeKeyLoader = async (): Promise<string | undefined> => {
    const explicit = options.opencodeApiKey?.trim();
    if (explicit) return explicit;
    return loadOpenCodeGoKey(options.opencodeAuthPath);
  };
  const opencodeRunner: QuotaUsageRunner =
    options.opencodeRunner ??
    ((limits) =>
      fetchOpenCodeGoUsage(
        opencodeKeyLoader,
        opencodeFetchImpl,
        Math.min(limits.timeoutMs, DEFAULT_HTTP_TIMEOUT_MS),
        limits.maxStdoutBytes
      ));
  const workbuddyFetchImpl = options.workbuddyFetch ?? fetch;
  const workbuddyRunner: QuotaUsageRunner =
    options.workbuddyRunner ??
    ((limits) =>
      fetchWorkbuddyUsage(
        () => loadWorkbuddyAuth(options.workbuddyAuthPath),
        workbuddyFetchImpl,
        now(),
        Math.min(limits.timeoutMs, DEFAULT_HTTP_TIMEOUT_MS),
        limits.maxStdoutBytes
      ));

  let updatedAt = 0;
  let subscriberCount = 0;
  let periodicTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const listeners = new Set<(snapshot: QuotaSnapshot) => void>();

  const buildSnapshot = (): QuotaSnapshot => ({
    updatedAt,
    providers: {
      antigravity: cloneState(antigravitySlot.getState()),
      opencode: cloneState(opencodeSlot.getState()),
      workbuddy: cloneState(workbuddySlot.getState())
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

  const createSlot = (
    runner: QuotaUsageRunner,
    parse: (raw: string) => QuotaGroup[],
    matchesProvider: (provider: string) => boolean
  ): ProviderQuotaSlot => {
    let state: ProviderQuotaState = { kind: "idle" };
    let consecutiveFailures = 0;
    let nextEligibleAt = 0;
    let inFlight: Promise<void> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const lastActivityBySession = new Map<string, SessionActivity>();

    const clearDebounce = (): void => {
      if (debounceTimer !== null) {
        clearTimeoutFn(debounceTimer);
        debounceTimer = null;
      }
    };

    const refreshSlot = (): Promise<void> => {
      if (disposed) return Promise.resolve();
      if (inFlight !== null) return inFlight;
      if (now() < nextEligibleAt) return Promise.resolve();

      const promise = (async (): Promise<void> => {
        try {
          const raw = await runner({ timeoutMs, maxStdoutBytes });
          const groups = parse(raw);
          const fetchedAt = now();
          state = { kind: "ok", fetchedAt, groups };
          updatedAt = Math.max(updatedAt, fetchedAt);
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
          updatedAt = Math.max(updatedAt, attemptedAt);
          emit();
        } finally {
          inFlight = null;
        }
      })();

      inFlight = promise;
      return promise;
    };

    const scheduleDebounce = (): void => {
      if (disposed || subscriberCount <= 0) return;
      clearDebounce();
      debounceTimer = setTimeoutFn(() => {
        debounceTimer = null;
        if (disposed || subscriberCount <= 0) return;
        void refreshSlot();
      }, postTurnDebounceMs);
      if (typeof debounceTimer === "object" && debounceTimer !== null && "unref" in debounceTimer) {
        debounceTimer.unref?.();
      }
    };

    return {
      getState: () => state,
      refresh: refreshSlot,
      shouldRefreshOnSubscribe: () => state.kind === "idle" || now() >= nextEligibleAt,
      observeSessions: (sessions, subscribed) => {
        if (disposed) return;
        const seen = new Set<string>();
        let shouldRefresh = false;

        for (const session of sessions) {
          if (!matchesProvider(session.provider)) continue;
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

        if (shouldRefresh && subscribed) {
          scheduleDebounce();
        }
      },
      clearDebounce,
      dispose: () => {
        clearDebounce();
        lastActivityBySession.clear();
      }
    };
  };

  const antigravitySlot = createSlot(
    antigravityRunner,
    parseAgyUsage,
    (provider) => /antigravity/i.test(provider)
  );
  const opencodeSlot = createSlot(
    opencodeRunner,
    parseOpenCodeGoUsage,
    (provider) => /^opencode/i.test(provider)
  );
  const workbuddySlot = createSlot(
    workbuddyRunner,
    parseWorkbuddyCredits,
    (provider) => /workbuddy/i.test(provider)
  );
  const slots = [antigravitySlot, opencodeSlot, workbuddySlot];

  const clearPeriodicTimer = (): void => {
    if (periodicTimer !== null) {
      clearTimeoutFn(periodicTimer);
      periodicTimer = null;
    }
  };

  const nextPeriodicDelay = (): number => {
    const offset = jitterMs > 0 ? (random() * 2 - 1) * jitterMs : 0;
    return Math.max(1_000, Math.round(baseIntervalMs + offset));
  };

  const refresh = async (): Promise<QuotaSnapshot> => {
    if (disposed) return buildSnapshot();
    await Promise.all(slots.map((slot) => slot.refresh()));
    return buildSnapshot();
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

  const addSubscriber = (): void => {
    if (disposed) return;
    const wasIdle = subscriberCount === 0;
    subscriberCount += 1;
    if (wasIdle) {
      schedulePeriodic();
      for (const slot of slots) {
        if (slot.shouldRefreshOnSubscribe()) {
          void slot.refresh();
        }
      }
    }
  };

  const removeSubscriber = (): void => {
    if (subscriberCount <= 0) return;
    subscriberCount -= 1;
    if (subscriberCount === 0) {
      clearPeriodicTimer();
      for (const slot of slots) slot.clearDebounce();
    }
  };

  const observeSessions = (sessions: readonly SessionSnapshot[]): void => {
    if (disposed) return;
    const subscribed = subscriberCount > 0;
    for (const slot of slots) slot.observeSessions(sessions, subscribed);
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
    listeners.clear();
    for (const slot of slots) slot.dispose();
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
