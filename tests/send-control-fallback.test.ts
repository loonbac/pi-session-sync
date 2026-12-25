import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import { startControlServer } from "../src/extension/control-server.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("POST /send falls back on not_found and refuses duplicate send on post-connect io_error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "send-fallback-"));
  const presenceDir = join(dir, "presence");
  mkdirSync(presenceDir, { recursive: true });

  const deadSock = join(dir, "dead.sock");
  const staleServer = createNetServer();
  await new Promise<void>((resolve) => staleServer.listen(deadSock, resolve));
  staleServer.on("connection", (sock) => sock.destroy());

  const sessionId = "rpc-session-1";
  const presenceFile = join(presenceDir, `${sessionId}.1.json`);

  const received: string[] = [];
  const control = await startControlServer({
    sessionId,
    onCommand: (command, _model, _image, text) => {
      if (command === "send" && typeof text === "string") {
        received.push(text);
        return true;
      }
      return { ok: false, error: "invalid_frame" };
    }
  });

  const registry = createSessionRegistry();
  const token = "test-token-fallback";
  const server = createSyncServer({ registry, token, presenceDir });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;

  try {
    const pub = await fetch(`${base}/publish`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        app: "pi-session-sync",
        sessionId,
        name: "port",
        cwd: "/home/loonbac/Proyectos/port",
        provider: "opencode-go",
        model: "muse-ember-1.1",
        activity: "idle",
        startedAt: Math.floor(Date.now() / 1000),
        approvals: [],
        control: { endpoint: control.endpoint }
      })
    });
    assert.equal(pub.status, 204);

    // Without a presence record (not_found), /send routes cleanly via control.endpoint.
    const sendRes = await fetch(`${base}/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionId, message: "hola pi" })
    });
    assert.equal(sendRes.status, 200);
    assert.deepEqual(received, ["hola pi"]);

    // Once a presence socket connects and aborts before ACK (ambiguous io_error),
    // /send must return 502 and NEVER duplicate-deliver via control.endpoint.
    writeFileSync(
      presenceFile,
      JSON.stringify({ version: 1, sessionId, endpoint: deadSock, createdAt: Date.now() })
    );
    const ambiguousRes = await fetch(`${base}/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionId, message: "no duplicar" })
    });
    assert.equal(ambiguousRes.status, 502);
    assert.deepEqual(received, ["hola pi"]);

    // Empty message must still be rejected as 400 without hitting control.endpoint.
    const emptyRes = await fetch(`${base}/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ sessionId, message: "" })
    });
    assert.equal(emptyRes.status, 400);
    assert.deepEqual(received, ["hola pi"]);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    control.stop();
    await new Promise<void>((resolve) => staleServer.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bin/pi-session-sync prepends user tool directories to PATH for spawned Pi sessions", () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "pi-sync-wrapper-"));
  try {
    const localBin = join(fakeHome, ".local", "bin");
    const piBin = join(fakeHome, ".pi", "agent", "bin");
    const nodeBinDir = join(fakeHome, ".local", "share", "pi-node", "current", "bin");
    mkdirSync(localBin, { recursive: true });
    mkdirSync(piBin, { recursive: true });
    mkdirSync(nodeBinDir, { recursive: true });

    const fakeNode = join(nodeBinDir, "node");
    writeFileSync(fakeNode, "#!/usr/bin/env bash\nprintf 'PATH=%s\\n' \"$PATH\"\n");
    chmodSync(fakeNode, 0o755);

    const out = execFileSync(join(repoRoot, "bin", "pi-session-sync"), [], {
      env: {
        HOME: fakeHome,
        PATH: "/usr/bin:/bin",
        PI_SYNC_NODE_BIN: fakeNode
      },
      encoding: "utf8"
    });
    const line = out.trim();
    assert.ok(line.startsWith("PATH="), `unexpected output: ${line}`);
    const entries = line.slice("PATH=".length).split(":");
    assert.ok(entries.includes(localBin), `PATH missing ~/.local/bin: ${line}`);
    assert.ok(entries.includes(piBin), `PATH missing ~/.pi/agent/bin: ${line}`);
    assert.ok(entries.includes(nodeBinDir), `PATH missing pi-node bin: ${line}`);
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
