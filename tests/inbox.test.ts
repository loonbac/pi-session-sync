import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { resolveSyncConfig } from "../src/shared/config.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";
import { startInboxClient } from "../src/extension/inbox-client.js";
import type { ControlRequestFrame, SessionPublish } from "../src/shared/types.js";

const TOKEN = "test-inbox-token";

function makePublish(over: Partial<SessionPublish> = {}): SessionPublish {
  return {
    app: "pi-session-sync",
    sessionId: "remote-sess-1",
    name: "loonflakes",
    cwd: "/home/loonbac/.nixos",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    activity: "idle",
    startedAt: 1_700_000_000,
    approvals: [],
    host: "nixos-pc",
    ...over
  };
}

async function startTestServer(daemonHost = "vps-hostbrr") {
  const presenceDir = mkdtempSync(join(tmpdir(), "pi-sync-inbox-test-"));
  const sessionsDir = mkdtempSync(join(tmpdir(), "pi-sync-inbox-sessions-"));
  const registry = createSessionRegistry();
  const server = createSyncServer({
    registry,
    token: TOKEN,
    presenceDir,
    sessionsDir,
    daemonHost
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    registry,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(presenceDir, { recursive: true, force: true });
      rmSync(sessionsDir, { recursive: true, force: true });
    }
  };
}

test("resolveSyncConfig supports PI_SYNC_URL, PI_SYNC_HOST_LABEL, and inboxEnabled", () => {
  const local = resolveSyncConfig({ PI_SYNC_TOKEN: "t", PI_SYNC_HOST: "127.0.0.1", PI_SYNC_PORT: "42771" });
  assert.equal(local.clientBaseUrl, "http://127.0.0.1:42771");
  assert.equal(local.inboxEnabled, false);
  assert.ok(local.hostLabel.length > 0);

  const remote = resolveSyncConfig({
    PI_SYNC_TOKEN: "t",
    PI_SYNC_URL: "http://100.78.76.81:42771/",
    PI_SYNC_HOST_LABEL: "nixos-pc"
  });
  assert.equal(remote.clientBaseUrl, "http://100.78.76.81:42771");
  assert.equal(remote.hostLabel, "nixos-pc");
  assert.equal(remote.inboxEnabled, true);

  const loopbackUrl = resolveSyncConfig({
    PI_SYNC_TOKEN: "t",
    PI_SYNC_URL: "http://127.0.0.1:42991"
  });
  assert.equal(loopbackUrl.clientBaseUrl, "http://127.0.0.1:42991");
  assert.equal(loopbackUrl.inboxEnabled, false);

  const forcedInbox = resolveSyncConfig({
    PI_SYNC_TOKEN: "t",
    PI_SYNC_URL: "http://127.0.0.1:42991",
    PI_SYNC_INBOX: "1"
  });
  assert.equal(forcedInbox.inboxEnabled, true);

  const dir = mkdtempSync(join(tmpdir(), "pi-sync-url-file-"));
  try {
    const urlFile = join(dir, "url");
    writeFileSync(urlFile, "http://100.78.76.81:42771/\n", "utf8");
    const fromFile = resolveSyncConfig({ PI_SYNC_TOKEN: "t", PI_SYNC_URL_FILE: urlFile });
    assert.equal(fromFile.clientBaseUrl, "http://100.78.76.81:42771");
    assert.equal(fromFile.inboxEnabled, true);

    const overriddenByHost = resolveSyncConfig({
      PI_SYNC_TOKEN: "t",
      PI_SYNC_HOST: "127.0.0.1",
      PI_SYNC_URL_FILE: urlFile
    });
    assert.equal(overriddenByHost.clientBaseUrl, "http://127.0.0.1:42771");
    assert.equal(overriddenByHost.inboxEnabled, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /publish preserves host and GET /sessions exposes host and daemonHost", async () => {
  const srv = await startTestServer("vps-hostbrr");
  try {
    const pub = await fetch(`${srv.baseUrl}/publish`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`
      },
      body: JSON.stringify(makePublish({ host: "nixos-pc" }))
    });
    assert.equal(pub.status, 204);

    const res = await fetch(`${srv.baseUrl}/sessions`, {
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      daemonHost?: string;
      sessions: { sessionId: string; host?: string }[];
    };
    assert.equal(body.daemonHost, "vps-hostbrr");
    assert.equal(body.sessions.length, 1);
    assert.equal(body.sessions[0].host, "nixos-pc");
  } finally {
    await srv.close();
  }
});

test("GET /inbox requires Bearer auth", async () => {
  const srv = await startTestServer("vps-hostbrr");
  try {
    const res = await fetch(`${srv.baseUrl}/inbox?sessionId=remote-sess-1`);
    assert.equal(res.status, 401);
  } finally {
    await srv.close();
  }
});

test("POST /send to offline remote session returns 503 session_offline", async () => {
  const srv = await startTestServer("vps-hostbrr");
  try {
    await fetch(`${srv.baseUrl}/publish`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`
      },
      body: JSON.stringify(makePublish({ sessionId: "remote-offline", host: "nixos-pc" }))
    });

    const send = await fetch(`${srv.baseUrl}/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`
      },
      body: JSON.stringify({ sessionId: "remote-offline", message: "hola" })
    });
    assert.equal(send.status, 503);
    const body = (await send.json()) as { error: string };
    assert.equal(body.error, "session_offline");
  } finally {
    await srv.close();
  }
});

test("startInboxClient delivers /send and /abort over SSE /inbox and acks via /inbox/ack", async () => {
  const srv = await startTestServer("vps-hostbrr");
  const received: ControlRequestFrame[] = [];
  let client: ReturnType<typeof startInboxClient> | null = null;
  try {
    await fetch(`${srv.baseUrl}/publish`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`
      },
      body: JSON.stringify(makePublish({ sessionId: "remote-live", host: "nixos-pc" }))
    });

    client = startInboxClient({
      sessionId: "remote-live",
      baseUrl: srv.baseUrl,
      authHeaders: async () => ({ Authorization: `Bearer ${TOKEN}` }),
      reconnectMs: 50,
      onCommand: async (frame) => {
        received.push(frame);
        return { version: 1, kind: "control-result", id: frame.id, ok: true };
      }
    });

    // Wait for SSE /inbox connection to be established
    const deadline = Date.now() + 2_000;
    while (client.getState() !== "connected" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(client.getState(), "connected");

    // 1. Deliver /send with sender attribution
    const send = await fetch(`${srv.baseUrl}/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`
      },
      body: JSON.stringify({
        sessionId: "remote-live",
        message: "actualiza port",
        senderSessionId: "vps-port-1",
        senderName: "port",
        senderHost: "vps-hostbrr"
      })
    });
    assert.equal(send.status, 200);
    const sendBody = (await send.json()) as { id: string };
    assert.ok(sendBody.id.length > 0);
    assert.equal(received.length, 1);
    assert.equal(received[0].command, "send");
    assert.equal(received[0].text, "actualiza port");
    assert.deepEqual(received[0].sender, {
      sessionId: "vps-port-1",
      name: "port",
      host: "vps-hostbrr"
    });

    // 2. Deliver /abort over the same /inbox channel
    const abortRes = await fetch(`${srv.baseUrl}/abort`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`
      },
      body: JSON.stringify({ sessionId: "remote-live" })
    });
    assert.equal(abortRes.status, 200);
    assert.equal(received.length, 2);
    assert.equal(received[1].command, "abort");
  } finally {
    client?.stop();
    await srv.close();
  }
});

test("POST /send rejects unregistered session even if an inbox stream is attached", async () => {
  const srv = await startTestServer("vps-hostbrr");
  const received: ControlRequestFrame[] = [];
  const client = startInboxClient({
    sessionId: "unregistered-victim",
    baseUrl: srv.baseUrl,
    authHeaders: async () => ({ Authorization: `Bearer ${TOKEN}` }),
    reconnectMs: 50,
    onCommand: async (f) => { received.push(f); return { version: 1, kind: "control-result", id: f.id, ok: true }; }
  });
  try {
    while (client.getState() !== "connected") await new Promise((r) => setTimeout(r, 15));
    const send = await fetch(`${srv.baseUrl}/send`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ sessionId: "unregistered-victim", message: "secret" })
    });
    assert.equal(send.status, 404);
    assert.equal(received.length, 0);
  } finally { client.stop(); await srv.close(); }
});

test("GET /thread for a remote session proxies read-thread over /inbox", async () => {
  const srv = await startTestServer("vps-hostbrr");
  let client: ReturnType<typeof startInboxClient> | null = null;
  try {
    await fetch(`${srv.baseUrl}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(makePublish({ sessionId: "remote-thread-live", host: "nixos-pc" }))
    });
    client = startInboxClient({
      sessionId: "remote-thread-live",
      baseUrl: srv.baseUrl,
      authHeaders: async () => ({ Authorization: `Bearer ${TOKEN}` }),
      reconnectMs: 50,
      onCommand: async (frame) => {
        assert.equal(frame.command, "read-thread");
        return {
          version: 1,
          kind: "control-result",
          id: frame.id,
          ok: true,
          thread: {
            entries: [
              { id: "u1", timestamp: "2025-01-01T00:00:01Z", role: "user", text: "hola" },
              { id: "a1", timestamp: "2025-01-01T00:00:02Z", role: "assistant", text: "respuesta" }
            ],
            todos: [{ id: 1, title: "hacer algo", status: "pending" }],
            thinkingLevel: "high"
          }
        };
      }
    });
    while (client.getState() !== "connected") await new Promise((r) => setTimeout(r, 15));

    const res = await fetch(`${srv.baseUrl}/thread?sessionId=remote-thread-live`, {
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-cache");
    const body = (await res.json()) as {
      entries: { id: string; text: string }[];
      todos: { id: number; title: string; status: string }[];
      thinkingLevel?: string;
    };
    assert.deepEqual(body.entries.map((e) => e.text), ["hola", "respuesta"]);
    assert.deepEqual(body.todos, [{ id: 1, title: "hacer algo", status: "pending" }]);
    assert.equal(body.thinkingLevel, "high");
  } finally {
    client?.stop();
    await srv.close();
  }
});

test("GET /thread forwards since= to a remote session and returns filtered entries", async () => {
  const srv = await startTestServer("vps-hostbrr");
  let client: ReturnType<typeof startInboxClient> | null = null;
  const seenSince: Array<string | undefined> = [];
  try {
    await fetch(`${srv.baseUrl}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(makePublish({ sessionId: "remote-thread-since", host: "nixos-pc" }))
    });
    const allEntries = [
      { id: "u1", timestamp: "2025-01-01T00:00:01Z", role: "user", text: "viejo" },
      { id: "a1", timestamp: "2025-01-01T00:00:03Z", role: "assistant", text: "nuevo" }
    ];
    client = startInboxClient({
      sessionId: "remote-thread-since",
      baseUrl: srv.baseUrl,
      authHeaders: async () => ({ Authorization: `Bearer ${TOKEN}` }),
      reconnectMs: 50,
      onCommand: async (frame) => {
        seenSince.push(frame.since);
        const entries = frame.since
          ? allEntries.filter((entry) => entry.timestamp > frame.since!)
          : allEntries;
        return {
          version: 1,
          kind: "control-result",
          id: frame.id,
          ok: true,
          thread: { entries, todos: [] }
        };
      }
    });
    while (client.getState() !== "connected") await new Promise((r) => setTimeout(r, 15));

    const res = await fetch(
      `${srv.baseUrl}/thread?sessionId=remote-thread-since&since=${encodeURIComponent("2025-01-01T00:00:02Z")}`,
      { headers: { authorization: `Bearer ${TOKEN}` } }
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { entries: { text: string }[] };
    assert.deepEqual(seenSince, ["2025-01-01T00:00:02Z"]);
    assert.deepEqual(body.entries.map((entry) => entry.text), ["nuevo"]);
  } finally {
    client?.stop();
    await srv.close();
  }
});

test("GET /thread for an offline remote session degrades to an empty thread", async () => {
  const srv = await startTestServer("vps-hostbrr");
  try {
    await fetch(`${srv.baseUrl}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(makePublish({ sessionId: "remote-thread-offline", host: "nixos-pc" }))
    });
    const res = await fetch(`${srv.baseUrl}/thread?sessionId=remote-thread-offline`, {
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { entries: unknown[]; todos: unknown[] };
    assert.deepEqual(body.entries, []);
    assert.deepEqual(body.todos, []);
  } finally {
    await srv.close();
  }
});

test("inbox delivers large payload (>64 KiB) without tearing down stream on backpressure", async () => {
  const srv = await startTestServer("vps-hostbrr");
  const received: ControlRequestFrame[] = [];
  const client = startInboxClient({
    sessionId: "remote-large",
    baseUrl: srv.baseUrl,
    authHeaders: async () => ({ Authorization: `Bearer ${TOKEN}` }),
    reconnectMs: 50,
    onCommand: async (f) => { received.push(f); return { version: 1, kind: "control-result", id: f.id, ok: true }; }
  });
  try {
    await fetch(`${srv.baseUrl}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(makePublish({ sessionId: "remote-large", host: "nixos-pc" }))
    });
    while (client.getState() !== "connected") await new Promise((r) => setTimeout(r, 15));
    const res = await fetch(`${srv.baseUrl}/image`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ sessionId: "remote-large", mediaType: "image/png", data: "A".repeat(80_000), text: "big" })
    });
    assert.equal(res.status, 200);
    assert.equal(received[0]?.image?.data.length, 80_000);
    assert.equal(client.getState(), "connected");
  } finally { client.stop(); await srv.close(); }
});
