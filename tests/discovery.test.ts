import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import type { SessionPublish } from "../src/shared/types.js";

/**
 * S1 de odd/tasks/pi-session-manager.md: el daemon deja de detectar Pis
 * abiertos. `GET /sessions` lista solo lo publicado por la extensión; los
 * registros de presencia y los transcripts dejan de alimentar la lista viva.
 * Estos tests fijan exactamente esa ausencia.
 */

function tempDir(prefix = "pi-no-discovery-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function samplePublish(over: Partial<SessionPublish> & { sessionId: string }): SessionPublish {
  return {
    app: "pi-session-sync",
    sessionId: over.sessionId,
    name: "test-session",
    cwd: "/home/user/project",
    provider: "test-provider",
    model: "test-model",
    activity: "idle",
    startedAt: Math.floor(Date.now() / 1000),
    approvals: [],
    ...over
  };
}

async function createLiveSocket(dir: string, name = "live.sock"): Promise<{ endpoint: string; close: () => Promise<void> }> {
  const endpoint = path.join(dir, name);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(endpoint, () => resolve()));
  return {
    endpoint,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

function writePresenceRecord(dir: string, sessionId: string, endpoint: string, createdAt = Date.now()): void {
  fs.writeFileSync(
    path.join(dir, `${sessionId}.hash1234567890.json`),
    JSON.stringify({ version: 1, sessionId, endpoint, createdAt })
  );
}

function writeTranscript(
  sessionsDir: string,
  project: string,
  sessionId: string,
  timestampIso: string,
  cwd: string
): void {
  const projDir = path.join(sessionsDir, project);
  fs.mkdirSync(projDir, { recursive: true });
  const lines = [
    { type: "session", version: 3, id: sessionId, timestamp: timestampIso, cwd },
    { type: "model_change", id: "m1", provider: "anthropic", modelId: "claude-3-7-sonnet" },
    { type: "message", id: "u1", timestamp: timestampIso, message: { role: "user", content: [{ type: "text", text: "primera pregunta de la sesión" }] } }
  ];
  fs.writeFileSync(path.join(projDir, `${timestampIso.replace(/:/g, "-")}_${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
}

test("S1: the live aggregate lists only published sessions — presence-only and transcript-only sessions are gone", async () => {
  const pDir = tempDir();
  const sDir = tempDir();
  const sock = await createLiveSocket(pDir);
  try {
    writePresenceRecord(pDir, "attached-1", sock.endpoint);
    writeTranscript(sDir, "transcript-only", "tr-1", new Date().toISOString(), "/home/user/transcript-only");

    const registry = createSessionRegistry({ sessionTtlMs: 0 });
    registry.publish(samplePublish({ sessionId: "pub-1" }));

    const aggregate = registry.aggregate();
    assert.deepEqual(
      aggregate.sessions.map((s) => s.sessionId),
      ["pub-1"],
      "ni attached ni transcript entran ya en la lista viva"
    );
    assert.equal(aggregate.sessions[0].source, "published");
  } finally {
    await sock.close();
    fs.rmSync(pDir, { recursive: true, force: true });
    fs.rmSync(sDir, { recursive: true, force: true });
  }
});

test("S1: GET /sessions serves only published sessions even with live presence records and fresh transcripts", async () => {
  const pDir = tempDir();
  const sDir = tempDir();
  const sock = await createLiveSocket(pDir);
  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const server: Server = createSyncServer({
    registry,
    token: "device-token-for-tests",
    presenceDir: pDir,
    sessionsDir: sDir
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const port = (server.address() as AddressInfo).port;
  try {
    writePresenceRecord(pDir, "attached-2", sock.endpoint);
    writeTranscript(sDir, "recent-project", "tr-2", new Date().toISOString(), "/home/user/recent-project");

    await fetch(`http://127.0.0.1:${port}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: "Bearer device-token-for-tests" },
      body: JSON.stringify(samplePublish({ sessionId: "pub-2" }))
    });

    const aggregate = (await (await fetch(`http://127.0.0.1:${port}/sessions`, {
      headers: { Authorization: "Bearer device-token-for-tests" }
    })).json()) as { sessions: Array<{ sessionId: string; source?: string }> };

    assert.deepEqual(
      aggregate.sessions.map((s) => s.sessionId),
      ["pub-2"],
      "una sesión que solo dejó presencia o transcript ya no aparece"
    );
    assert.equal(aggregate.sessions[0].source, "published");
  } finally {
    await sock.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(pDir, { recursive: true, force: true });
    fs.rmSync(sDir, { recursive: true, force: true });
  }
});
