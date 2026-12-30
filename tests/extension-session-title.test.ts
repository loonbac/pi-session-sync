import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import registerExtension, { deriveSessionTitle } from "../src/extension/index.js";

describe("deriveSessionTitle", () => {
  it("derives a concise capitalized title from a normal first prompt", () => {
    assert.equal(deriveSessionTitle("arreglar el bug del toast en mobile"), "Arreglar el bug del toast en mobile");
    assert.equal(
      deriveSessionTitle("[Image#1] mira este error en el sidebar cuando cierro la sesión de port en producción"),
      "Mira este error en el sidebar cuando cierro la…"
    );
  });

  it("ignores bare slash commands and empty prompts", () => {
    assert.equal(deriveSessionTitle("   "), null);
    assert.equal(deriveSessionTitle("/compact"), null);
    assert.equal(deriveSessionTitle("/reload"), null);
    assert.equal(deriveSessionTitle("[Image#1]"), null);
  });

  it("strips peer-message header line and uses the task body", () => {
    const prompt = "[Peer message from port on Korosoft (session: abc)]\nActualizar el watcher de blood";
    assert.equal(deriveSessionTitle(prompt), "Actualizar el watcher de blood");
  });

  it("strips pi-sync-daemon transport prefix and ignores system notices and trivial greetings", () => {
    assert.equal(
      deriveSessionTitle("Session message from pi-sync-daemon (correlation a36c500ab832): hola!"),
      null
    );
    assert.equal(
      deriveSessionTitle("Session message from pi-sync-daemon (correlation 0d97e12f): revisar cuando sale blood"),
      "Revisar cuando sale blood"
    );
    assert.equal(
      deriveSessionTitle("[System-generated Gentle Agents notification, not written by the user] Subagent output"),
      null
    );
  });
});

describe("extension session naming lifecycle", () => {
  it("auto-names an unnamed session from its first prompt and syncs later getSessionName changes", async () => {
    const published: Array<{ name?: string; sessionId?: string }> = [];
    const server = http.createServer((req, res) => {
      if (req.url === "/publish" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          try {
            published.push(JSON.parse(body) as { name?: string; sessionId?: string });
          } catch {
            // ignore
          }
          res.writeHead(204).end();
        });
        return;
      }
      res.writeHead(204).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const prevHost = process.env.PI_SYNC_HOST;
    const prevPort = process.env.PI_SYNC_PORT;
    const prevToken = process.env.PI_SYNC_TOKEN;
    const prevInbox = process.env.PI_SYNC_INBOX;
    process.env.PI_SYNC_HOST = "127.0.0.1";
    process.env.PI_SYNC_PORT = String(port);
    process.env.PI_SYNC_TOKEN = "test-token";
    process.env.PI_SYNC_INBOX = "0";

    const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
    let currentSessionName: string | undefined = undefined;
    const setNameCalls: string[] = [];

    const pi = {
      setSessionName(name: string) {
        setNameCalls.push(name);
        currentSessionName = name;
      },
      on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      events: {
        on() {
          return () => undefined;
        }
      }
    };

    const ctx = {
      cwd: "/tmp/port",
      model: { provider: "test", id: "m1" },
      sessionManager: {
        getSessionId: () => "sess-auto-title-1",
        getSessionName: () => currentSessionName
      }
    };

    const emit = async (eventName: string, payload: unknown = {}) => {
      for (const fn of handlers.get(eventName) ?? []) {
        await fn(payload, ctx);
      }
    };

    try {
      registerExtension(pi as never);
      await emit("session_start");
      assert.equal(published[published.length - 1]?.name, "port");

      // First user prompt arrives as custom pi-sync-daemon message (like web PWA /send):
      // trivial greeting is skipped, next substantive custom message sets the title.
      await emit("before_agent_start", {
        messageType: "custom",
        message: { content: "Session message from pi-sync-daemon (correlation aaa): hola!" }
      });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(setNameCalls.length, 0);

      await emit("before_agent_start", {
        messageType: "custom",
        message: { content: "Session message from pi-sync-daemon (correlation bbb): revisar por qué falla el watcher de blood" }
      });
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(setNameCalls, ["Revisar por qué falla el watcher de blood"]);
      assert.equal(published[published.length - 1]?.name, "Revisar por qué falla el watcher de blood");

      // Second prompt does NOT overwrite the already-named session.
      await emit("before_agent_start", { prompt: "otro mensaje cualquiera" });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(setNameCalls.length, 1);

      // Manual rename via Pi (/name) is picked up on next publish.
      currentSessionName = "Blood watcher v2";
      await emit("agent_start");
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(published[published.length - 1]?.name, "Blood watcher v2");

      await emit("session_shutdown");
    } finally {
      if (prevHost === undefined) delete process.env.PI_SYNC_HOST;
      else process.env.PI_SYNC_HOST = prevHost;
      if (prevPort === undefined) delete process.env.PI_SYNC_PORT;
      else process.env.PI_SYNC_PORT = prevPort;
      if (prevToken === undefined) delete process.env.PI_SYNC_TOKEN;
      else process.env.PI_SYNC_TOKEN = prevToken;
      if (prevInbox === undefined) delete process.env.PI_SYNC_INBOX;
      else process.env.PI_SYNC_INBOX = prevInbox;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
