import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createPendingMessageStore } from "../src/sync/pending-messages.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import type { ControlRequestFrame } from "../src/shared/types.js";

function openInboxStream(
  baseUrl: string,
  token: string,
  sessionId: string
): {
  frames: ControlRequestFrame[];
  connected: Promise<void>;
  waitForFrame: (index: number, timeoutMs?: number) => Promise<ControlRequestFrame>;
  close: () => void;
} {
  const frames: ControlRequestFrame[] = [];
  const waiters: Array<() => void> = [];
  let resolveConnected!: () => void;
  const connected = new Promise<void>((resolve) => {
    resolveConnected = resolve;
  });

  const url = new URL(`/inbox?sessionId=${encodeURIComponent(sessionId)}`, baseUrl);
  const req = http.request(
    {
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: { authorization: `Bearer ${token}` }
    },
    (res) => {
      res.setEncoding("utf8");
      let buf = "";
      res.on("data", (chunk: string) => {
        buf += chunk;
        if (buf.includes(": connected")) {
          resolveConnected();
        }
        let sep = buf.indexOf("\n\n");
        while (sep >= 0) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
          if (block.includes("event: command") && dataLine) {
            const frame = JSON.parse(dataLine.slice("data: ".length)) as ControlRequestFrame;
            frames.push(frame);
            for (const notify of waiters.splice(0)) notify();
          }
          sep = buf.indexOf("\n\n");
        }
      });
    }
  );
  req.on("error", () => undefined);
  req.end();

  const waitForFrame = (index: number, timeoutMs = 3_000): Promise<ControlRequestFrame> => {
    if (frames[index]) return Promise.resolve(frames[index]!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for frame ${index}`)), timeoutMs);
      const check = () => {
        if (frames[index]) {
          clearTimeout(timer);
          resolve(frames[index]!);
        } else {
          waiters.push(check);
        }
      };
      waiters.push(check);
    });
  };

  return {
    frames,
    connected,
    waitForFrame,
    close: () => req.destroy()
  };
}

describe("createPendingMessageStore", () => {
  it("persists per-session FIFO messages atomically with private permissions and survives reload", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-pending-store-"));
    try {
      const file = join(dir, "state", "pending-messages.json");
      const store = createPendingMessageStore({ file });
      const a1 = store.enqueue({ sessionId: "session-a", message: "first alert" });
      const b1 = store.enqueue({ sessionId: "session-b", message: "other session alert" });
      const a2 = store.enqueue({ sessionId: "session-a", message: "second alert" });

      assert.deepEqual(
        store.list("session-a").map((r) => r.message),
        ["first alert", "second alert"]
      );
      assert.deepEqual(
        store.list("session-b").map((r) => r.message),
        ["other session alert"]
      );
      assert.equal(store.count(), 3);
      assert.equal(store.count("session-a"), 2);
      assert.equal(statSync(file).mode & 0o777, 0o600);

      // Reload from disk simulates daemon restart.
      const reloaded = createPendingMessageStore({ file });
      assert.deepEqual(
        reloaded.list("session-a").map((r) => r.id),
        [a1.id, a2.id]
      );
      assert.equal(reloaded.remove(a1.id), true);
      assert.equal(reloaded.remove(a1.id), false);
      assert.deepEqual(
        createPendingMessageStore({ file }).list("session-a").map((r) => r.id),
        [a2.id]
      );
      assert.deepEqual(
        createPendingMessageStore({ file }).list("session-b").map((r) => r.id),
        [b1.id]
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts empty without crashing if the persisted file is corrupt", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-pending-corrupt-"));
    try {
      const file = join(dir, "pending-messages.json");
      writeFileSync(file, "{not valid json");
      const store = createPendingMessageStore({ file });
      assert.equal(store.count(), 0);
      assert.deepEqual(store.list("session-a"), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sync server per-session durable pending queue", () => {
  it("queues offline /send when queueIfOffline is true, ignores unrelated sessions, and drains strictly to the owning session on reconnect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-pending-http-"));
    const token = "test-secret-token";
    const pendingMessages = createPendingMessageStore({ file: join(dir, "pending-messages.json") });
    const registry = createSessionRegistry();
    const server = createSyncServer({
      registry,
      token,
      presenceDir: join(dir, "empty-presence"),
      pendingMessages
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const otherInbox = openInboxStream(base, token, "session-other");
    let ownerInbox: ReturnType<typeof openInboxStream> | null = null;
    try {
      await otherInbox.connected;

      // Without queueIfOffline, offline /send keeps existing 404 behavior and queues nothing.
      const legacyRes = await fetch(`${base}/send`, {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionId: "session-owner", message: "should not queue" })
      });
      assert.equal(legacyRes.status, 404);
      assert.equal(pendingMessages.count(), 0);

      // Empty message is rejected with 400 even when queueIfOffline is true.
      const emptyRes = await fetch(`${base}/send`, {
        method: "POST",
        headers,
        body: JSON.stringify({ sessionId: "session-owner", message: "   ", queueIfOffline: true })
      });
      assert.equal(emptyRes.status, 400);
      assert.equal(pendingMessages.count(), 0);

      // With queueIfOffline: true, offline /send persists for session-owner and responds 202.
      const queuedRes = await fetch(`${base}/send`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: "session-owner",
          message: "Watcher triggered: blood v0.5.0 released",
          queueIfOffline: true
        })
      });
      assert.equal(queuedRes.status, 202);
      const queuedBody = (await queuedRes.json()) as { id: string; queued: boolean; sessionId: string };
      assert.equal(queuedBody.queued, true);
      assert.equal(queuedBody.sessionId, "session-owner");
      assert.equal(pendingMessages.count("session-owner"), 1);

      // Unrelated session MUST NOT receive session-owner's event.
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(otherInbox.frames.length, 0);

      // First reconnect rejects ack -> message stays persisted on disk.
      ownerInbox = openInboxStream(base, token, "session-owner");
      const firstFrame = await ownerInbox.waitForFrame(0);
      assert.equal(firstFrame.command, "send");
      assert.equal(firstFrame.text, "Watcher triggered: blood v0.5.0 released");
      await fetch(`${base}/inbox/ack`, {
        method: "POST",
        headers,
        body: JSON.stringify({ version: 1, kind: "control-result", id: firstFrame.id, ok: false, error: "busy" })
      });
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(pendingMessages.count("session-owner"), 1);
      ownerInbox.close();

      // Second reconnect accepts ack -> delivered and removed from disk.
      ownerInbox = openInboxStream(base, token, "session-owner");
      const retryFrame = await ownerInbox.waitForFrame(0);
      assert.equal(retryFrame.command, "send");
      assert.equal(retryFrame.text, "Watcher triggered: blood v0.5.0 released");
      const ackRes = await fetch(`${base}/inbox/ack`, {
        method: "POST",
        headers,
        body: JSON.stringify({ version: 1, kind: "control-result", id: retryFrame.id, ok: true })
      });
      assert.equal(ackRes.status, 204);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(pendingMessages.count("session-owner"), 0);
      assert.equal(otherInbox.frames.length, 0);
    } finally {
      otherInbox.close();
      ownerInbox?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
