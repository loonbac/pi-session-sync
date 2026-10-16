import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { forwardMessage } from "../src/sync/forward.js";

const SESSION = "01a13d56b06974b0a93a325cf20314ba";

function presenceDir(): string {
  return mkdtempSync(join(tmpdir(), "pi-sync-presence-"));
}

function record(sessionId: string, endpoint: string): string {
  return JSON.stringify({ version: 1, sessionId, endpoint, createdAt: 1_700_000_000 });
}

test("without a live record the message has nowhere to go", async () => {
  const dir = presenceDir();
  try {
    await assert.rejects(
      forwardMessage({ presenceDir: dir, sessionId: SESSION, message: "hola" }),
      /not_found/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale record whose socket is gone is not a live session", async () => {
  const dir = presenceDir();
  try {
    writeFileSync(join(dir, `${SESSION}.deadtoken1234567890123.json`), record(SESSION, join(dir, "dead.sock")));
    await assert.rejects(
      forwardMessage({ presenceDir: dir, sessionId: SESSION, message: "hola" }),
      /not_found/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an oversized message is refused before touching any socket", async () => {
  const dir = presenceDir();
  try {
    await assert.rejects(
      forwardMessage({ presenceDir: dir, sessionId: SESSION, message: "x".repeat(9000) }),
      /too_large|oversized/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function withListener(
  onFrame: (frame: Record<string, unknown>, reply: (ack: Record<string, unknown>) => void) => void,
  run: (endpoint: string) => Promise<void>
): Promise<void> {
  const dir = presenceDir();
  const endpoint = join(dir, "live.sock");
  const server = createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      const frame = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>;
      onFrame(frame, (ack) => socket.end(`${JSON.stringify(ack)}\n`));
    });
  });
  await new Promise<void>((resolve) => server.listen(endpoint, () => resolve()));
  try {
    await run(endpoint);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a live session receives the frame and its ack settles the send", async () => {
  const dir = presenceDir();
  const seen: Record<string, unknown>[] = [];
  await withListener(
    (frame, reply) => {
      seen.push(frame);
      reply({ version: 1, kind: "ack", id: frame.id, accepted: true });
    },
    async (endpoint) => {
      writeFileSync(join(dir, `${SESSION}.livetoken123456789012.json`), record(SESSION, endpoint));
      const result = await forwardMessage({
        presenceDir: dir,
        sessionId: SESSION,
        message: "hola desde la PWA"
      });
      assert.equal(result.accepted, true);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].kind, "notification");
      assert.equal(seen[0].recipientSessionId, SESSION);
      assert.equal(seen[0].message, "hola desde la PWA");
      assert.equal(typeof seen[0].senderSessionId, "string");
    }
  );
  rmSync(dir, { recursive: true, force: true });
});

test("a rejection from the session surfaces instead of pretending delivery", async () => {
  const dir = presenceDir();
  await withListener(
    (frame, reply) => {
      reply({ version: 1, kind: "ack", id: frame.id, accepted: false, error: "rejected" });
    },
    async (endpoint) => {
      writeFileSync(join(dir, `${SESSION}.livetoken123456789012.json`), record(SESSION, endpoint));
      await assert.rejects(
        forwardMessage({ presenceDir: dir, sessionId: SESSION, message: "hola" }),
        /remote_rejected/
      );
    }
  );
  rmSync(dir, { recursive: true, force: true });
});
