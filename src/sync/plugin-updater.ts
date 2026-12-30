import { execFile as defaultExecFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PluginUpdateItem, PluginUpdatePhase, PluginUpdateState } from "../shared/types.js";
import type { ManagedSessionInfo, SessionManager } from "./session-manager.js";

const execFileAsync = promisify(defaultExecFile);

const DEFAULT_CHECK_INTERVAL_MS = 1_800_000; // 30 min
const DEFAULT_INITIAL_DELAY_MS = 30_000;
const COMMAND_TIMEOUT_MS = 20_000;
const INSTALL_TIMEOUT_MS = 120_000;
const PI_NPM_PACKAGE = "@earendil-works/pi-coding-agent";
const SEMVER_RE = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/;

interface DiscoveredGitTarget {
  name: string;
  dir: string;
}

export interface PluginUpdaterOptions {
  /** How often to check for plugin updates, in ms. Default: 30 minutes. */
  checkIntervalMs?: number;
  /** Delay before the first automatic check after startBackgroundCheck(). Default: 30s. */
  initialDelayMs?: number;
  /** When true (default), automatically applies updates if no managed Pi sessions are active. */
  autoApplyWhenIdle?: boolean;
  /** Pi agent directory containing `settings.json`, `npm/`, and `git/`. Defaults to `~/.pi/agent`. */
  piAgentDir?: string;
  /** Pi CLI binary path (`PI_SYNC_PI_BIN`). When set, also checks and updates Pi itself. */
  piBin?: string;
  /** Managed session lifecycle controller for close-all / reopen-all. */
  sessionManager?: Pick<SessionManager, "list" | "stopAll" | "start">;
  /** Called right after stopping managed sessions so the daemon can retire them from registry. */
  onSessionsRetired?: (sessionIds: string[]) => void;
  /** Injectable update checker for deterministic tests. */
  checkForUpdates?: () => Promise<PluginUpdateItem[]>;
  /** Injectable update installer for deterministic tests. */
  installUpdates?: (updates: PluginUpdateItem[]) => Promise<void>;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Injectable timers for deterministic tests. */
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

export interface PluginUpdater {
  getState(): PluginUpdateState;
  isUpdating(): boolean;
  checkNow(): Promise<PluginUpdateState>;
  applyUpdates(): Promise<PluginUpdateState>;
  startBackgroundCheck(): void;
  subscribe(listener: (state: PluginUpdateState) => void): () => void;
  dispose(): void;
}

function parseNpmPackageName(spec: string): string | null {
  const raw = spec.slice("npm:".length).trim();
  if (!raw) return null;
  if (raw.startsWith("@")) {
    const slash = raw.indexOf("/");
    if (slash < 0) return null;
    const versionAt = raw.indexOf("@", slash + 1);
    return versionAt > 0 ? raw.slice(0, versionAt) : raw;
  }
  const versionAt = raw.indexOf("@");
  return versionAt > 0 ? raw.slice(0, versionAt) : raw;
}

function readPackageJson(filePath: string): { version?: string; scripts?: Record<string, string> } | null {
  try {
    if (!existsSync(filePath)) return null;
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as { version?: string; scripts?: Record<string, string> };
  } catch {
    return null;
  }
}

function readConfiguredPackages(piAgentDir: string): string[] {
  try {
    const settingsPath = join(piAgentDir, "settings.json");
    if (!existsSync(settingsPath)) return [];
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return [];
    const packages = (parsed as { packages?: unknown }).packages;
    if (!Array.isArray(packages)) return [];
    return packages.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
  } catch {
    return [];
  }
}

async function runCmd(
  bin: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<string> {
  const { stdout } = await execFileAsync(bin, args, {
    cwd: options.cwd,
    timeout: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env }
  });
  return stdout.trim();
}

async function checkPiVersion(piBin: string): Promise<PluginUpdateItem | null> {
  const [rawCurrent, latestVersion] = await Promise.all([
    runCmd(piBin, ["--version"]),
    runCmd("npm", ["view", PI_NPM_PACKAGE, "version"])
  ]);
  const currentVersion = rawCurrent.match(SEMVER_RE)?.[0] ?? rawCurrent.trim();
  if (!currentVersion || !latestVersion || latestVersion === currentVersion) return null;
  return { name: "pi", kind: "pi", currentVersion, latestVersion };
}

async function checkNpmPackage(piAgentDir: string, pkgName: string): Promise<PluginUpdateItem | null> {
  const pkgJson = readPackageJson(join(piAgentDir, "npm", "node_modules", pkgName, "package.json"));
  const currentVersion = pkgJson?.version?.trim();
  if (!currentVersion) return null;
  const latestVersion = await runCmd("npm", ["view", pkgName, "version"]);
  if (!latestVersion || latestVersion === currentVersion) return null;
  return { name: pkgName, kind: "npm", currentVersion, latestVersion };
}

async function checkGitDirectory(dir: string, label: string): Promise<PluginUpdateItem | null> {
  if (!existsSync(join(dir, ".git"))) return null;
  // Never clobber local patches (e.g. patched extensions): skip dirty working trees.
  const dirty = await runCmd("git", ["-C", dir, "status", "--porcelain"]);
  if (dirty.length > 0) return null;
  const localSha = await runCmd("git", ["-C", dir, "rev-parse", "HEAD"]);
  await runCmd("git", ["-C", dir, "fetch", "-q", "origin", "HEAD"]);
  const remoteSha = await runCmd("git", ["-C", dir, "rev-parse", "FETCH_HEAD"]);
  if (!localSha || !remoteSha || localSha === remoteSha) return null;
  // Ahead/diverged local work is not an update: only a remote descendant can be fast-forwarded.
  try {
    await runCmd("git", ["-C", dir, "merge-base", "--is-ancestor", "HEAD", "FETCH_HEAD"]);
  } catch {
    return null;
  }
  return {
    name: label,
    kind: "git",
    currentVersion: localSha.slice(0, 7),
    latestVersion: remoteSha.slice(0, 7)
  };
}

function cloneState(state: PluginUpdateState): PluginUpdateState {
  switch (state.kind) {
    case "idle":
    case "checking":
      return { ...state };
    case "available":
      return { ...state, updates: state.updates.map((u) => ({ ...u })) };
    case "updating":
      return { ...state, updates: state.updates.map((u) => ({ ...u })) };
    case "error":
      return { ...state, updates: state.updates.map((u) => ({ ...u })) };
  }
}

function previousTimestamps(state: PluginUpdateState): { lastCheckedAt: number | null; lastUpdatedAt: number | null } {
  switch (state.kind) {
    case "idle":
    case "checking":
    case "error":
      return { lastCheckedAt: state.lastCheckedAt, lastUpdatedAt: state.lastUpdatedAt };
    case "available":
      return { lastCheckedAt: state.checkedAt, lastUpdatedAt: state.lastUpdatedAt };
    case "updating":
      return { lastCheckedAt: state.startedAt, lastUpdatedAt: null };
  }
}

function previousUpdates(state: PluginUpdateState): PluginUpdateItem[] {
  switch (state.kind) {
    case "idle":
    case "checking":
      return [];
    case "available":
    case "updating":
    case "error":
      return state.updates.map((u) => ({ ...u }));
  }
}

/**
 * Periodic Pi plugin update checker & session-safe updater.
 *
 * Explicit state machine:
 *   idle -> checking -> idle | available | updating | error
 *   available -> updating -> idle | error
 *   error -> checking | updating
 *
 * When updates are applied, all managed Pi sessions are snapshotted, stopped,
 * and unconditionally reopened via `resumeSessionId` in a `finally` block so
 * an installation failure never leaves the user without their sessions.
 */
export function createPluginUpdater(options: PluginUpdaterOptions = {}): PluginUpdater {
  const checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const autoApplyWhenIdle = options.autoApplyWhenIdle ?? true;
  const piAgentDir = options.piAgentDir ?? join(homedir(), ".pi", "agent");
  const piBin = options.piBin?.trim() || "";
  const now = options.now ?? Date.now;
  const setTimeoutFn = options.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;

  const gitTargets = new Map<string, DiscoveredGitTarget>();

  async function defaultCheckForUpdates(): Promise<PluginUpdateItem[]> {
    const packages = readConfiguredPackages(piAgentDir);
    gitTargets.clear();
    const tasks: Array<Promise<PluginUpdateItem | null>> = [];
    if (piBin) {
      tasks.push(checkPiVersion(piBin));
    }
    const usedLabels = new Set<string>();
    const uniqueLabel = (preferred: string, dir: string): string => {
      let label = preferred;
      if (usedLabels.has(label)) {
        const parts = dir.split("/").filter(Boolean);
        label = `${parts[parts.length - 2] ?? "repo"}/${preferred}`;
      }
      const base = label;
      let n = 2;
      while (usedLabels.has(label)) label = `${base}-${n++}`;
      usedLabels.add(label);
      return label;
    };

    for (const entry of packages) {
      if (entry.startsWith("npm:")) {
        const pkgName = parseNpmPackageName(entry);
        if (pkgName) tasks.push(checkNpmPackage(piAgentDir, pkgName));
      } else if (entry.startsWith("git:")) {
        const repoPath = entry.slice("git:".length).trim().replace(/\.git$/, "");
        if (repoPath) {
          const dir = join(piAgentDir, "git", repoPath);
          const label = uniqueLabel(repoPath, dir);
          gitTargets.set(label, { name: label, dir });
          tasks.push(checkGitDirectory(dir, label));
        }
      } else {
        const dir = resolve(piAgentDir, entry);
        const label = uniqueLabel(basename(dir), dir);
        gitTargets.set(label, { name: label, dir });
        tasks.push(checkGitDirectory(dir, label));
      }
    }

    const settled = await Promise.allSettled(tasks);
    const failures = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    const successes = settled.filter((r) => r.status === "fulfilled").length;
    if (tasks.length > 0 && successes === 0 && failures.length > 0) {
      const first = failures[0]?.reason;
      throw new Error(`plugin update check failed: ${first instanceof Error ? first.message : String(first)}`);
    }
    if (failures.length > 0) {
      console.error(`[pi-session-sync] plugin update check partially failed (${failures.length}/${tasks.length})`);
    }
    const updates: PluginUpdateItem[] = [];
    for (const result of settled) {
      if (result.status === "fulfilled" && result.value) {
        updates.push(result.value);
      }
    }
    return updates;
  }

  async function defaultInstallUpdates(updates: PluginUpdateItem[]): Promise<void> {
    if (piBin && updates.some((u) => u.kind === "pi")) {
      await runCmd(piBin, ["update", "pi"], { timeoutMs: INSTALL_TIMEOUT_MS });
    }

    const npmSpecs = updates.filter((u) => u.kind === "npm").map((u) => `${u.name}@latest`);
    if (npmSpecs.length > 0) {
      await runCmd("npm", ["install", "--no-audit", "--no-fund", ...npmSpecs], {
        cwd: join(piAgentDir, "npm"),
        timeoutMs: INSTALL_TIMEOUT_MS
      });
    }

    for (const item of updates) {
      if (item.kind !== "git") continue;
      const target = gitTargets.get(item.name);
      if (!target) continue;
      await runCmd("git", ["-C", target.dir, "pull", "--ff-only"], { timeoutMs: INSTALL_TIMEOUT_MS });
      const pkg = readPackageJson(join(target.dir, "package.json"));
      if (pkg?.scripts?.build) {
        await runCmd("npm", ["run", "build"], { cwd: target.dir, timeoutMs: INSTALL_TIMEOUT_MS });
      }
    }
  }

  const checkForUpdates = options.checkForUpdates ?? defaultCheckForUpdates;
  const installUpdates = options.installUpdates ?? defaultInstallUpdates;

  let state: PluginUpdateState = { kind: "idle", lastCheckedAt: null, lastUpdatedAt: null };
  let lastUpdatedAt: number | null = null;
  let inFlightCheck: Promise<PluginUpdateState> | null = null;
  let inFlightUpdate: Promise<PluginUpdateState> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const listeners = new Set<(next: PluginUpdateState) => void>();

  function setState(next: PluginUpdateState): void {
    state = next;
    const snapshot = cloneState(state);
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // One broken SSE listener must not break other clients or the updater.
      }
    }
  }

  function scheduleNext(delayMs: number): void {
    if (disposed) return;
    if (timer) clearTimeoutFn(timer);
    timer = setTimeoutFn(() => {
      timer = null;
      if (disposed) return;
      void checkNow().finally(() => {
        if (!disposed) scheduleNext(checkIntervalMs);
      });
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
  }

  async function runUpdateFlow(updates: PluginUpdateItem[]): Promise<PluginUpdateState> {
    if (updates.length === 0) {
      setState({ kind: "idle", lastCheckedAt: now(), lastUpdatedAt });
      return cloneState(state);
    }

    const activeSessions: ManagedSessionInfo[] = options.sessionManager?.list() ?? [];
    const startedAt = now();

    const setPhase = (phase: PluginUpdatePhase): void => {
      setState({
        kind: "updating",
        startedAt,
        updates,
        phase,
        sessionCount: activeSessions.length
      });
    };

    setPhase("stopping_sessions");
    let flowError: string | null = null;
    try {
      if (activeSessions.length > 0 && options.sessionManager) {
        await options.sessionManager.stopAll();
        options.onSessionsRetired?.(activeSessions.map((s) => s.sessionId));
      }
      if (disposed) return cloneState(state);
      setPhase("installing");
      await installUpdates(updates);
    } catch (error) {
      flowError = error instanceof Error ? error.message : String(error);
    } finally {
      const stillLive = new Set((options.sessionManager?.list() ?? []).map((s) => s.sessionId));
      const toReopen = activeSessions.filter((s) => !stillLive.has(s.sessionId));
      if (!disposed && toReopen.length > 0 && options.sessionManager) {
        setPhase("reopening_sessions");
        const results = await Promise.allSettled(
          toReopen.map((session) =>
            options.sessionManager!.start({
              workspaceId: session.workspaceId,
              path: session.path,
              resumeSessionId: session.sessionId
            })
          )
        );
        const failed = toReopen
          .filter((_, i) => results[i]?.status === "rejected")
          .map((s) => s.sessionId);
        if (failed.length > 0) {
          const msg = `no se pudieron reabrir sesiones: ${failed.join(", ")}`;
          flowError = flowError ? `${flowError}; ${msg}` : msg;
        }
      }
    }
    if (disposed) return cloneState(state);

    const finishedAt = now();
    if (flowError) {
      setState({
        kind: "error",
        attemptedAt: finishedAt,
        lastCheckedAt: finishedAt,
        lastUpdatedAt,
        error: flowError,
        updates
      });
    } else {
      lastUpdatedAt = finishedAt;
      setState({
        kind: "idle",
        lastCheckedAt: finishedAt,
        lastUpdatedAt
      });
    }
    return cloneState(state);
  }

  function applyUpdates(): Promise<PluginUpdateState> {
    if (disposed) return Promise.resolve(cloneState(state));
    if (inFlightUpdate) return inFlightUpdate;
    const task = (async (): Promise<PluginUpdateState> => {
      if (inFlightCheck) {
        await inFlightCheck.catch(() => undefined);
        if (disposed) return cloneState(state);
        if (inFlightUpdate) return inFlightUpdate;
        if (state.kind !== "available" && state.kind !== "error") return cloneState(state);
      }
      let updates = previousUpdates(state);
      if (updates.length === 0) {
        try {
          updates = await checkForUpdates();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const ts = previousTimestamps(state);
          setState({ kind: "error", attemptedAt: now(), lastCheckedAt: ts.lastCheckedAt, lastUpdatedAt, error: message, updates: [] });
          return cloneState(state);
        }
      }
      if (disposed) return cloneState(state);
      return runUpdateFlow(updates);
    })().finally(() => {
      inFlightUpdate = null;
    });
    inFlightUpdate = task;
    return task;
  }

  async function checkNow(): Promise<PluginUpdateState> {
    if (disposed) return cloneState(state);
    if (state.kind === "updating" && inFlightUpdate) return cloneState(state);
    if (inFlightCheck) return inFlightCheck;

    const priorUpdates = previousUpdates(state);
    const ts = previousTimestamps(state);
    setState({ kind: "checking", lastCheckedAt: ts.lastCheckedAt, lastUpdatedAt });

    const task = (async (): Promise<PluginUpdateState> => {
      try {
        const updates = await checkForUpdates();
        if (disposed) return cloneState(state);
        if (inFlightUpdate) return inFlightUpdate;
        if (state.kind === "updating") return cloneState(state);
        const checkedAt = now();
        if (updates.length === 0) {
          setState({ kind: "idle", lastCheckedAt: checkedAt, lastUpdatedAt });
          return cloneState(state);
        }
        const activeCount = options.sessionManager?.list().length ?? 0;
        if (autoApplyWhenIdle && activeCount === 0 && !inFlightUpdate) {
          const updateTask = runUpdateFlow(updates).finally(() => {
            inFlightUpdate = null;
          });
          inFlightUpdate = updateTask;
          return await updateTask;
        }
        setState({ kind: "available", checkedAt, lastUpdatedAt, updates });
        return cloneState(state);
      } catch (error) {
        if (disposed) return cloneState(state);
        if (inFlightUpdate) return inFlightUpdate;
        if (state.kind === "updating") return cloneState(state);
        const message = error instanceof Error ? error.message : String(error);
        setState({
          kind: "error",
          attemptedAt: now(),
          lastCheckedAt: ts.lastCheckedAt,
          lastUpdatedAt,
          error: message,
          updates: priorUpdates
        });
        return cloneState(state);
      }
    })().finally(() => {
      inFlightCheck = null;
    });

    inFlightCheck = task;
    return task;
  }

  return {
    getState(): PluginUpdateState {
      return cloneState(state);
    },
    isUpdating(): boolean {
      return state.kind === "updating";
    },
    checkNow,
    applyUpdates,
    startBackgroundCheck(): void {
      if (disposed || timer) return;
      scheduleNext(initialDelayMs);
    },
    subscribe(listener: (next: PluginUpdateState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      disposed = true;
      if (timer) {
        clearTimeoutFn(timer);
        timer = null;
      }
      listeners.clear();
    }
  };
}
