import test from "node:test";
import assert from "node:assert/strict";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createSessionManager, SessionManagerError } from "../src/sync/session-manager.js";

function scratchDir(prefix = "pi-sessmgr-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A `pi` stand-in that stays alive, records argv/cwd/env, and dies on SIGTERM. */
function writeFakePi(dir: string, name = "fake-pi.mjs", behavior = "stay"): string {
  const script = join(dir, name);
  const stayAlive = behavior === "stay" ? "setInterval(() => {}, 1000);" : "setTimeout(() => process.exit(0), 50);";
  writeFileSync(
    script,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(process.env.FAKE_PI_LOG || "/dev/null", JSON.stringify({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  token: process.env.PI_SYNC_TOKEN ?? null
}) + "\\n");
process.on("SIGTERM", () => process.exit(0));
${stayAlive}
`
  );
  chmodSync(script, 0o755);
  return script;
}

/** A controllable child for a spawn that never dies on its own: stdin close and SIGTERM are observable. */
class FakeChild extends EventEmitter {
  stdinEnded = false;
  signals: string[] = [];
  exitCode: number | null = null;
  signalCode: string | null = null;
  stderr: EventEmitter = new EventEmitter();
  stdin = { end: () => { this.stdinEnded = true; } };
  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(signal);
    setImmediate(() => this.emit("exit", null, signal));
    return true;
  }
}

test("session-manager: start spawns `pi --mode rpc` in the workspace with a fresh session id and inherited env", async () => {
  const dir = scratchDir();
  const piBin = writeFakePi(dir);
  const log = join(dir, "invocations.log");
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  const manager = createSessionManager({
    piBin,
    baseEnv: { ...process.env, FAKE_PI_LOG: log, PI_SYNC_TOKEN: "daemon-token" },
    killTimeoutMs: 500
  });
  try {
    const started = await manager.start({ workspaceId: "ws-1", path: workspace });
    assert.match(started.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, "sesión nueva: uuid v4");
    assert.equal(started.workspaceId, "ws-1");
    assert.equal(started.mode, "new");

    const live = manager.list();
    assert.equal(live.length, 1);
    assert.equal(live[0].sessionId, started.sessionId);
    assert.equal(live[0].workspaceId, "ws-1");
    assert.equal(live[0].path, workspace);
    assert.equal(typeof live[0].startedAt, "number");

    await delay(150); // the stub records its invocation asynchronously
    const record = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1) as string) as {
      argv: string[];
      cwd: string;
      token: string | null;
    };
    assert.deepEqual(record.argv, ["--mode", "rpc", "--session-id", started.sessionId]);
    assert.equal(record.cwd, workspace);
    assert.equal(record.token, "daemon-token", "el hijo hereda el entorno del daemon");

    await manager.stop(started.sessionId);
    assert.equal(manager.list().length, 0, "stop olvida la sesión");
  } finally {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session-manager: resume passes `--session <resumeSessionId>` and keeps that id", async () => {
  const dir = scratchDir();
  const piBin = writeFakePi(dir, "fake-pi.mjs");
  const log = join(dir, "invocations.log");
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  const manager = createSessionManager({
    piBin,
    baseEnv: { ...process.env, FAKE_PI_LOG: log },
    killTimeoutMs: 500
  });
  try {
    const started = await manager.start({ workspaceId: "ws-2", path: workspace, resumeSessionId: "old-session-id" });
    assert.equal(started.sessionId, "old-session-id");
    assert.equal(started.mode, "resume");

    await delay(150);
    const record = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1) as string) as { argv: string[] };
    assert.deepEqual(record.argv, ["--mode", "rpc", "--session", "old-session-id"]);

    await manager.stop(started.sessionId);
  } finally {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session-manager: allows multiple live sessions in the same workspace while rejecting duplicate live resumeSessionId", async () => {
  const dir = scratchDir();
  const piBin = writeFakePi(dir);
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  const manager = createSessionManager({ piBin, baseEnv: process.env, killTimeoutMs: 500 });
  try {
    const first = await manager.start({ workspaceId: "ws-3", path: workspace });
    const second = await manager.start({ workspaceId: "ws-3", path: workspace });
    assert.equal(second.workspaceId, first.workspaceId);
    assert.notEqual(second.sessionId, first.sessionId);
    assert.equal(manager.list().filter((s) => s.workspaceId === "ws-3").length, 2);

    // Resuming an already-live sessionId is still a typed conflict.
    await assert.rejects(
      () => manager.start({ workspaceId: "ws-3", path: workspace, resumeSessionId: first.sessionId }),
      (error: unknown) => error instanceof SessionManagerError && error.code === "conflict"
    );
  } finally {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session-manager: a child that exits on its own frees the workspace", async () => {
  const dir = scratchDir();
  const piBin = writeFakePi(dir, "fake-pi-exit.mjs", "exit");
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  const manager = createSessionManager({ piBin, baseEnv: process.env, killTimeoutMs: 500, startupGraceMs: 10 });
  try {
    await manager.start({ workspaceId: "ws-5", path: workspace });
    await delay(400); // the stub exits by itself after ~50ms
    assert.equal(manager.list().length, 0, "la salida del hijo libera el workspace");

    const restarted = await manager.start({ workspaceId: "ws-5", path: workspace });
    assert.equal(restarted.mode, "new");
  } finally {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session-manager: stop closes stdin immediately and SIGTERMs after the grace period", async () => {
  const child = new FakeChild();
  const spawnCalls: Array<{ bin: string; args: string[]; options: unknown }> = [];
  const manager = createSessionManager({
    piBin: "pi",
    baseEnv: {},
    killTimeoutMs: 80,
    startupGraceMs: 1,
    spawn: ((bin: string, args: string[], options: unknown) => {
      spawnCalls.push({ bin, args, options });
      return child as unknown as ChildProcess;
    }) as typeof nodeSpawn
  });
  try {
    const started = await manager.start({ workspaceId: "ws-6", path: "/tmp/whatever" });
    assert.equal(spawnCalls[0].bin, "pi");
    assert.deepEqual(spawnCalls[0].args, ["--mode", "rpc", "--session-id", started.sessionId]);
    assert.equal(
      (spawnCalls[0].options as { env?: Record<string, string> }).env?.GENTLE_SHELL_INTERACTIVE_HOST,
      "1",
      "managed sessions run as interactive RPC host so gentle-pi ask tools enable dialog flows (extension wraps them to the phone)"
    );

    const stopping = manager.stop(started.sessionId);
    assert.equal(child.stdinEnded, true, "el apagado ordenado cierra stdin de inmediato");
    assert.deepEqual(child.signals, [], "SIGTERM solo después del plazo");
    await stopping;
    assert.deepEqual(child.signals, ["SIGTERM"]);

    await assert.rejects(
      () => manager.stop(started.sessionId),
      (error: unknown) => error instanceof SessionManagerError && error.code === "not_found",
      "parar dos veces dice que la sesión ya no está gestionada"
    );
    await assert.rejects(
      () => manager.stop("nunca-existio"),
      (error: unknown) => error instanceof SessionManagerError && error.code === "not_found"
    );
  } finally {
    await manager.stopAll();
  }
});

test("session-manager: resume spawn also carries GENTLE_SHELL_INTERACTIVE_HOST=1 and preserves baseEnv without mutating it", async () => {
  const child = new FakeChild();
  const calls: Array<{ args: string[]; env?: Record<string, string> }> = [];
  const baseEnv = { PI_SYNC_HOST: "h", PI_SYNC_PORT: "1", PI_SYNC_TOKEN: "tok" };
  const manager = createSessionManager({
    piBin: "pi",
    baseEnv,
    killTimeoutMs: 80,
    startupGraceMs: 1,
    spawn: ((_bin: string, args: string[], options: { env?: Record<string, string> }) => {
      calls.push({ args, env: options.env });
      return child as unknown as ChildProcess;
    }) as typeof nodeSpawn
  });
  try {
    await manager.start({ workspaceId: "ws-r", path: "/tmp/whatever", resumeSessionId: "old-id" });
    assert.deepEqual(calls[0]?.args, ["--mode", "rpc", "--session", "old-id"]);
    assert.equal(calls[0]?.env?.GENTLE_SHELL_INTERACTIVE_HOST, "1");
    assert.equal(calls[0]?.env?.PI_SYNC_HOST, "h");
    assert.equal(calls[0]?.env?.PI_SYNC_TOKEN, "tok");
    assert.equal(Object.hasOwn(baseEnv, "GENTLE_SHELL_INTERACTIVE_HOST"), false);
    assert.notEqual(calls[0]?.env, baseEnv);
  } finally {
    await manager.stopAll();
  }
});

test("session-manager: a child that exits inside the startup grace rejects start as spawn_failed with stderr tail and is not listed", async () => {
  const child = new FakeChild();
  const manager = createSessionManager({
    piBin: "pi",
    baseEnv: {},
    startupGraceMs: 100,
    spawn: (() => child as unknown as ChildProcess) as typeof nodeSpawn
  });
  try {
    const starting = manager.start({ workspaceId: "ws-early-exit", path: "/tmp/whatever", resumeSessionId: "s-doomed" });
    await delay(10);
    child.stderr.emit("data", Buffer.from("boom: plugin load failed"));
    child.emit("exit", 1, null);
    await assert.rejects(
      () => starting,
      (error: unknown) =>
        error instanceof SessionManagerError &&
        error.code === "spawn_failed" &&
        /exited \(1\)/.test(error.message) &&
        error.message.includes("plugin load failed")
    );
    assert.equal(manager.list().length, 0, "un hijo que muere al arrancar no queda listado");
  } finally {
    await manager.stopAll();
  }
});

test("session-manager: a child that survives the startup grace resolves and stays listed", async () => {
  const child = new FakeChild();
  const manager = createSessionManager({
    piBin: "pi",
    baseEnv: {},
    killTimeoutMs: 80,
    startupGraceMs: 10,
    spawn: (() => child as unknown as ChildProcess) as typeof nodeSpawn
  });
  try {
    const started = await manager.start({ workspaceId: "ws-survives", path: "/tmp/whatever" });
    assert.equal(started.mode, "new");
    assert.deepEqual(
      manager.list().map((s) => s.sessionId),
      [started.sessionId]
    );
    await manager.stop(started.sessionId);
  } finally {
    await manager.stopAll();
  }
});

test("session-manager: stopAll stops every managed session (daemon shutdown)", async () => {
  const dir = scratchDir();
  const piBin = writeFakePi(dir);
  mkdirSync(join(dir, "a"));
  mkdirSync(join(dir, "b"));
  const manager = createSessionManager({ piBin, baseEnv: process.env, killTimeoutMs: 500 });
  try {
    await manager.start({ workspaceId: "ws-a", path: join(dir, "a") });
    await manager.start({ workspaceId: "ws-b", path: join(dir, "b") });
    assert.equal(manager.list().length, 2);

    await manager.stopAll();
    assert.equal(manager.list().length, 0, "al apagar el daemon no quedan hijos vivos");
  } finally {
    await manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
