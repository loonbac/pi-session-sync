import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createPluginUpdater } from "../src/sync/plugin-updater.js";
import type { PluginUpdateItem, PluginUpdateState } from "../src/shared/types.js";
import type { ManagedSessionInfo } from "../src/sync/session-manager.js";

const SAMPLE_UPDATES: PluginUpdateItem[] = [
  { name: "gentle-pi", kind: "npm", currentVersion: "5.4.0", latestVersion: "5.5.0" },
  { name: "gentle-engram", kind: "npm", currentVersion: "0.9.0", latestVersion: "0.10.0" }
];

function createFakeSessionManager(initial: ManagedSessionInfo[] = []) {
  let live = [...initial];
  const calls: string[] = [];
  const started: Array<{ workspaceId: string; path: string; resumeSessionId?: string }> = [];
  return {
    calls,
    started,
    list(): ManagedSessionInfo[] {
      return [...live];
    },
    async stopAll(): Promise<void> {
      calls.push("stopAll");
      live = [];
    },
    async start(input: { workspaceId: string; path: string; resumeSessionId?: string }) {
      calls.push(`start:${input.workspaceId}:${input.resumeSessionId ?? "new"}`);
      started.push(input);
      const sessionId = input.resumeSessionId ?? "new-id";
      live.push({ sessionId, workspaceId: input.workspaceId, path: input.path, startedAt: Date.now() });
      return { sessionId, workspaceId: input.workspaceId, mode: input.resumeSessionId ? ("resume" as const) : ("new" as const) };
    }
  };
}

describe("createPluginUpdater", () => {
  it("stays idle when no updates are available", async () => {
    let clock = 1_000;
    const updater = createPluginUpdater({
      now: () => ++clock,
      checkForUpdates: async () => [],
      installUpdates: async () => {
        throw new Error("should not install");
      }
    });

    assert.equal(updater.getState().kind, "idle");
    const result = await updater.checkNow();
    assert.equal(result.kind, "idle");
    assert.equal(result.lastCheckedAt, 1_001);
    assert.equal(updater.isUpdating(), false);
    updater.dispose();
  });

  it("auto-applies updates when periodic check finds updates and no managed sessions are running", async () => {
    const installed: PluginUpdateItem[][] = [];
    const phases: string[] = [];
    const manager = createFakeSessionManager([]);

    const updater = createPluginUpdater({
      sessionManager: manager,
      autoApplyWhenIdle: true,
      checkForUpdates: async () => SAMPLE_UPDATES,
      installUpdates: async (items) => {
        installed.push(items);
      }
    });
    updater.subscribe((state) => {
      phases.push(state.kind === "updating" ? `updating:${state.phase}` : state.kind);
    });

    const result = await updater.checkNow();
    assert.equal(result.kind, "idle");
    assert.ok(result.lastUpdatedAt !== null);
    assert.equal(installed.length, 1);
    assert.deepEqual(installed[0], SAMPLE_UPDATES);
    assert.deepEqual(phases, ["checking", "updating:stopping_sessions", "updating:installing", "idle"]);
    assert.deepEqual(manager.calls, []);
    updater.dispose();
  });

  it("transitions to available (does not kill sessions) when managed sessions are active", async () => {
    const manager = createFakeSessionManager([
      { sessionId: "s-1", workspaceId: "ws-1", path: "/repo/a", startedAt: 100 }
    ]);
    let installCalled = false;

    const updater = createPluginUpdater({
      sessionManager: manager,
      autoApplyWhenIdle: true,
      checkForUpdates: async () => SAMPLE_UPDATES,
      installUpdates: async () => {
        installCalled = true;
      }
    });

    const result = await updater.checkNow();
    assert.equal(result.kind, "available");
    assert.deepEqual(result.updates, SAMPLE_UPDATES);
    assert.equal(installCalled, false);
    assert.equal(manager.list().length, 1);
    updater.dispose();
  });

  it("closes all managed sessions, installs updates, and reopens every session resumed as it was", async () => {
    const manager = createFakeSessionManager([
      { sessionId: "s-1", workspaceId: "ws-1", path: "/repo/a", startedAt: 100 },
      { sessionId: "s-2", workspaceId: "ws-2", path: "/repo/b", startedAt: 200 }
    ]);
    const retired: string[][] = [];
    const order: string[] = [];
    const observedStates: PluginUpdateState[] = [];

    const updater = createPluginUpdater({
      sessionManager: manager,
      onSessionsRetired: (ids) => {
        retired.push(ids);
        order.push(`retire:${ids.join(",")}`);
      },
      checkForUpdates: async () => SAMPLE_UPDATES,
      installUpdates: async () => {
        assert.equal(updater.isUpdating(), true);
        assert.equal(manager.list().length, 0);
        order.push("install");
      }
    });
    updater.subscribe((state) => observedStates.push(state));

    await updater.checkNow();
    assert.equal(updater.getState().kind, "available");

    const finalState = await updater.applyUpdates();
    assert.equal(finalState.kind, "idle");
    assert.equal(updater.isUpdating(), false);
    assert.deepEqual(retired, [["s-1", "s-2"]]);
    assert.deepEqual(order, ["retire:s-1,s-2", "install"]);
    assert.deepEqual(manager.started, [
      { workspaceId: "ws-1", path: "/repo/a", resumeSessionId: "s-1" },
      { workspaceId: "ws-2", path: "/repo/b", resumeSessionId: "s-2" }
    ]);
    assert.deepEqual(
      manager.list().map((s) => s.sessionId),
      ["s-1", "s-2"]
    );
    const updatingPhases = observedStates
      .filter((s): s is Extract<PluginUpdateState, { kind: "updating" }> => s.kind === "updating")
      .map((s) => s.phase);
    assert.deepEqual(updatingPhases, ["stopping_sessions", "installing", "reopening_sessions"]);
    updater.dispose();
  });

  it("reopens captured sessions even if plugin installation fails, and preserves updates for retry", async () => {
    const manager = createFakeSessionManager([
      { sessionId: "s-1", workspaceId: "ws-1", path: "/repo/a", startedAt: 100 }
    ]);

    const updater = createPluginUpdater({
      sessionManager: manager,
      checkForUpdates: async () => SAMPLE_UPDATES,
      installUpdates: async () => {
        throw new Error("npm ECONNRESET");
      }
    });

    await updater.checkNow();
    const afterFailure = await updater.applyUpdates();
    assert.equal(afterFailure.kind, "error");
    assert.match(afterFailure.error, /npm ECONNRESET/);
    assert.deepEqual(afterFailure.updates, SAMPLE_UPDATES);
    assert.equal(updater.isUpdating(), false);
    // Session MUST be reopened despite install failure.
    assert.deepEqual(manager.started, [{ workspaceId: "ws-1", path: "/repo/a", resumeSessionId: "s-1" }]);
    assert.equal(manager.list().length, 1);
    updater.dispose();
  });

  it("surfaces a named reopen failure in the error state when a reopen start rejects", async () => {
    const manager = createFakeSessionManager([
      { sessionId: "s-1", workspaceId: "ws-1", path: "/repo/a", startedAt: 100 },
      { sessionId: "s-2", workspaceId: "ws-2", path: "/repo/b", startedAt: 200 }
    ]);
    const originalStart = manager.start;
    manager.start = async (input) => {
      if (input.resumeSessionId === "s-2") {
        throw new Error("session manager: spawn_failed (exited (1): broken plugin)");
      }
      return originalStart(input);
    };

    const updater = createPluginUpdater({
      sessionManager: manager,
      checkForUpdates: async () => SAMPLE_UPDATES,
      installUpdates: async () => {}
    });

    await updater.checkNow();
    const result = await updater.applyUpdates();
    assert.equal(result.kind, "error");
    assert.match(result.error, /no se pudieron reabrir sesiones: s-2/);
    assert.equal(updater.isUpdating(), false);
    assert.deepEqual(
      manager.list().map((s) => s.sessionId),
      ["s-1"]
    );
    updater.dispose();
  });

  it("reopens sessions and surfaces error when stopAll fails, instead of sticking in updating", async () => {
    const manager = createFakeSessionManager([
      { sessionId: "s-1", workspaceId: "ws-1", path: "/repo/a", startedAt: 100 }
    ]);
    manager.stopAll = async () => { throw new Error("stop boom"); };
    const updater = createPluginUpdater({
      sessionManager: manager,
      checkForUpdates: async () => SAMPLE_UPDATES,
      installUpdates: async () => { throw new Error("should not install after stop failure"); }
    });
    await updater.checkNow();
    const result = await updater.applyUpdates();
    assert.equal(result.kind, "error");
    assert.match(result.error, /stop boom/);
    assert.equal(updater.isUpdating(), false);
    assert.equal(manager.started.length, 0);
    assert.equal(manager.list().length, 1);
    updater.dispose();
  });

  it("schedules periodic background checks and stops cleanly on dispose", async () => {
    let checkCount = 0;
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    let cleared = 0;

    const updater = createPluginUpdater({
      initialDelayMs: 50,
      checkIntervalMs: 500,
      checkForUpdates: async () => {
        checkCount += 1;
        return [];
      },
      setTimeoutFn: ((fn: () => void, ms?: number) => {
        const entry = { fn, ms: ms ?? 0 };
        scheduled.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeoutFn: (() => {
        cleared += 1;
      }) as typeof clearTimeout
    });

    updater.startBackgroundCheck();
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0]!.ms, 50);

    scheduled[0]!.fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(checkCount, 1);
    assert.equal(scheduled.length, 2);
    assert.equal(scheduled[1]!.ms, 500);

    updater.dispose();
    assert.equal(cleared, 1);
  });

  it("default checker: only remote descendants count as updates, total probe failure surfaces as error", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-plugcheck-"));
    const git = (cwd: string, args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
      });
    try {
      const seed = join(root, "seed");
      mkdirSync(seed);
      git(seed, ["init", "-q", "-b", "main"]);
      writeFileSync(join(seed, "a.txt"), "a");
      git(seed, ["add", "."]);
      git(seed, ["commit", "-qm", "A"]);
      const work = join(root, "work");
      git(root, ["clone", "-q", seed, work]);
      writeFileSync(join(seed, "b.txt"), "b");
      git(seed, ["add", "."]);
      git(seed, ["commit", "-qm", "B"]);

      const agentDir = join(root, "agent");
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [work] }));
      const manager = createFakeSessionManager([
        { sessionId: "s-1", workspaceId: "ws-1", path: "/repo", startedAt: 1 }
      ]);
      const updater = createPluginUpdater({ piAgentDir: agentDir, sessionManager: manager, autoApplyWhenIdle: false });

      // Remote B descends from local A -> update available.
      const available = await updater.checkNow();
      assert.equal(available.kind, "available");

      // Local divergent commit on A -> no longer a descendant update.
      writeFileSync(join(work, "c.txt"), "c");
      git(work, ["add", "."]);
      git(work, ["commit", "-qm", "C-divergent"]);
      const diverged = await updater.checkNow();
      assert.equal(diverged.kind, "idle");

      // Broken remote -> every probe fails -> error state, not silent idle.
      git(work, ["remote", "set-url", "origin", join(root, "does-not-exist")]);
      const broken = await updater.checkNow();
      assert.equal(broken.kind, "error");
      assert.match(broken.error, /plugin update check failed/);
      updater.dispose();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("detects and installs Pi self-updates via piBin when a newer @earendil-works/pi-coding-agent version exists", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-selfupdate-"));
    const fakeBin = join(root, "bin");
    const agentDir = join(root, "agent");
    const logFile = join(root, "pi-calls.log");
    const versionFile = join(root, "pi-version.txt");
    mkdirSync(fakeBin, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [] }));
    writeFileSync(versionFile, "1.11.0\n");

    const fakePi = join(fakeBin, "pi");
    writeFileSync(
      fakePi,
      `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> ${JSON.stringify(logFile)}
if [[ "\${1:-}" == "--version" ]]; then
  cat ${JSON.stringify(versionFile)}
  exit 0
fi
if [[ "\${1:-}" == "update" && "\${2:-}" == "pi" ]]; then
  echo "1.12.0" > ${JSON.stringify(versionFile)}
  exit 0
fi
exit 1
`,
      { mode: 0o755 }
    );

    const fakeNpm = join(fakeBin, "npm");
    writeFileSync(
      fakeNpm,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "view" && "\${2:-}" == "@earendil-works/pi-coding-agent" && "\${3:-}" == "version" ]]; then
  echo "1.12.0"
  exit 0
fi
exit 1
`,
      { mode: 0o755 }
    );

    const prevPath = process.env.PATH ?? "";
    process.env.PATH = `${fakeBin}:${prevPath}`;
    try {
      const manager = createFakeSessionManager([
        { sessionId: "s-1", workspaceId: "ws-1", path: "/repo", startedAt: 1 }
      ]);
      const updater = createPluginUpdater({
        piAgentDir: agentDir,
        piBin: fakePi,
        sessionManager: manager,
        autoApplyWhenIdle: false
      });

      const available = await updater.checkNow();
      assert.equal(available.kind, "available");
      assert.deepEqual(available.updates, [
        { name: "pi", kind: "pi", currentVersion: "1.11.0", latestVersion: "1.12.0" }
      ]);

      const applied = await updater.applyUpdates();
      assert.equal(applied.kind, "idle");
      assert.deepEqual(manager.calls, ["stopAll", "start:ws-1:s-1"]);

      const nextCheck = await updater.checkNow();
      assert.equal(nextCheck.kind, "idle");

      const piLog = execFileSync("cat", [logFile], { encoding: "utf8" });
      assert.match(piLog, /^update pi$/m);
      updater.dispose();
    } finally {
      process.env.PATH = prevPath;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
