import test from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

const TOKEN = "device-token-for-tests";
const SESSION_ID = "thread-session-1";

function fixtureTranscript(dir: string): void {
  const lines = [
    { type: "message", id: "m1", timestamp: "2026-10-16T16:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "hola, ¿qué hora es?" }] } },
    { type: "message", id: "m2", timestamp: "2026-10-16T16:00:05.000Z", message: { role: "assistant", content: [{ type: "thinking", thinking: "miro el reloj del sistema" }, { type: "text", text: "Son las once y media." }] } },
    { type: "custom_message", customType: "pi-sync-daemon", content: "ruido interno", display: false, details: {} },
    { type: "message", id: "m3", timestamp: "2026-10-16T16:00:09.000Z", message: { role: "assistant", content: [{ type: "text", text: "¿Algo más?" }] } }
  ];
  mkdirSync(join(dir, "proj"), { recursive: true });
  writeFileSync(join(dir, "proj", `2026-10-16T16-00-00-000Z_${SESSION_ID}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
}

async function withThreadServer(
  run: (context: { base: string }) => Promise<void>
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-thread-"));
  try {
    fixtureTranscript(dir);
    const registry = createSessionRegistry({ sessionTtlMs: 0 });
    const server: Server = createSyncServer({
      registry,
      token: TOKEN,
      subagentCount: () => 0,
      sessionsDir: dir
    });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", reject);
      server.listen(0, "127.0.0.1");
    });
    const port = (server.address() as AddressInfo).port;
    try {
      await run({ base: `http://127.0.0.1:${port}` });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function get(base: string, path: string, token?: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Error answers are plain text ("Unauthorized", "Not Found"), like the
    // other private endpoints. Only success carries JSON.
  }
  return { status: response.status, body };
}

test("the thread needs the device token like every other private endpoint", async () => {
  await withThreadServer(async ({ base }) => {
    const { status } = await get(base, `/thread?sessionId=${SESSION_ID}`);
    assert.equal(status, 401);
  });
});

test("an unknown session is a 404, never an invented thread", async () => {
  await withThreadServer(async ({ base }) => {
    const { status } = await get(base, "/thread?sessionId=no-existe", TOKEN);
    assert.equal(status, 404);
  });
});

test("the thread carries role, text and thinking, skipping internal noise", async () => {
  await withThreadServer(async ({ base }) => {
    const { status, body } = await get(base, `/thread?sessionId=${SESSION_ID}`, TOKEN);
    assert.equal(status, 200);
    const entries = (body as { entries: unknown[] }).entries;
    assert.equal(entries.length, 3);
    const [user, assistant] = entries as [{ role: string; text: string }, { role: string; text: string; thinking: string }];
    assert.equal(user.role, "user");
    assert.match(user.text, /qué hora es/);
    assert.equal(assistant.role, "assistant");
    assert.match(assistant.thinking, /reloj del sistema/);
    assert.match(assistant.text, /once y media/);
  });
});

test("since= returns only what came after the cursor", async () => {
  await withThreadServer(async ({ base }) => {
    const { body } = await get(base, `/thread?sessionId=${SESSION_ID}&since=2026-10-16T16:00:06.000Z`, TOKEN);
    const entries = (body as { entries: { id: string }[] }).entries;
    assert.deepEqual(entries.map((e) => e.id), ["m3"]);
  });
});
