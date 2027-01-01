import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import registerExtension from "../src/extension/index.js";
import { deriveSessionTitle, titleLooksAutoDerived } from "../src/shared/session-title.js";

describe("deriveSessionTitle", () => {
  it("derives a concise capitalized title from a normal first prompt", () => {
    assert.equal(deriveSessionTitle("arreglar el bug del toast en mobile"), "Bug del toast en mobile");
    assert.equal(
      deriveSessionTitle("[Image#1] mira este error en el sidebar cuando cierro la sesión de port en producción"),
      "Mira este error"
    );
    assert.equal(
      deriveSessionTitle("quiero que revises cuando sale una nueva versión de blood y cuando salga hagas revisión mínima"),
      "Sale una nueva versión"
    );
    assert.equal(
      deriveSessionTitle('<skill name="impeccable">instrucciones enormes de la skill</skill> arreglar el bug del toast'),
      "Bug del toast"
    );
    // Greeting-led prompts: drop the greeting and never leave a dangling preposition.
    assert.equal(
      deriveSessionTitle("Hola, te aviso desde la sesión de mdm-gestor que el deploy quedó listo"),
      "Te aviso desde la sesión"
    );
    assert.equal(
      deriveSessionTitle("Hola, revisa el watcher de Blood cuando salga una versión nueva"),
      "Watcher de Blood"
    );
  });

  it("titleLooksAutoDerived recognises legacy truncations but not user-chosen names", () => {
    const firstPrompt = "quiero que revises cuando sale una nueva version de blood y cuando salga hagas revision minima";
    assert.equal(titleLooksAutoDerived("Quiero que revises cuando sale una nueva…", firstPrompt), true);
    assert.equal(titleLooksAutoDerived("Revises cuando sale una nueva…", firstPrompt), true);
    assert.equal(titleLooksAutoDerived("Sale una nueva version", firstPrompt), true);
    assert.equal(titleLooksAutoDerived("Watcher de Blood", firstPrompt), false);
    assert.equal(titleLooksAutoDerived("Mi sesión importante", firstPrompt), false);
  });

  it("ignores bare slash commands and empty prompts", () => {
    assert.equal(deriveSessionTitle("   "), null);
    assert.equal(deriveSessionTitle("/compact"), null);
    assert.equal(deriveSessionTitle("/reload"), null);
    assert.equal(deriveSessionTitle("[Image#1]"), null);
  });

  it("strips peer-message header line and uses the task body", () => {
    const prompt = "[Peer message from port on Korosoft (session: abc)]\nActualizar el watcher de blood";
    assert.equal(deriveSessionTitle(prompt), "Watcher de blood");
  });

  it("strips pi-sync-daemon transport prefix and ignores system notices and trivial greetings", () => {
    assert.equal(
      deriveSessionTitle("Session message from pi-sync-daemon (correlation a36c500ab832): hola!"),
      null
    );
    assert.equal(
      deriveSessionTitle("Session message from pi-sync-daemon (correlation 0d97e12f): revisar cuando sale blood"),
      "Sale blood"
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

    const prevUrl = process.env.PI_SYNC_URL;
    const prevHost = process.env.PI_SYNC_HOST;
    const prevPort = process.env.PI_SYNC_PORT;
    const prevToken = process.env.PI_SYNC_TOKEN;
    const prevInbox = process.env.PI_SYNC_INBOX;
    delete process.env.PI_SYNC_URL;
    process.env.PI_SYNC_HOST = "127.0.0.1";
    process.env.PI_SYNC_PORT = String(port);
    process.env.PI_SYNC_TOKEN = "test-token";
    process.env.PI_SYNC_INBOX = "0";

    const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
    let currentSessionName: string | undefined = undefined;
    const setNameCalls: string[] = [];
    const registeredTools: Array<{ name: string; execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }>; details?: Record<string, unknown> }> }> = [];

    const pi = {
      registerTool(tool: (typeof registeredTools)[number]) {
        registeredTools.push(tool);
      },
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

    const emitFirst = async (eventName: string, payload: unknown = {}): Promise<unknown> => {
      for (const fn of handlers.get(eventName) ?? []) {
        const result = await fn(payload, ctx);
        if (result !== undefined) return result;
      }
      return undefined;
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

      const guidance = (await emitFirst("before_agent_start", {
        messageType: "custom",
        systemPrompt: "Base prompt.",
        message: { content: "Session message from pi-sync-daemon (correlation bbb): revisar por qué falla el watcher de blood" }
      })) as { systemPrompt?: string } | undefined;
      assert.match(guidance?.systemPrompt ?? "", /set_session_title/, "el primer turno guía al agente a titular la sesión");
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(setNameCalls, ["Qué falla el watcher"]);
      assert.equal(published[published.length - 1]?.name, "Qué falla el watcher");

      // Second prompt does NOT overwrite the already-named fallback title,
      // but STILL injects set_session_title guidance because the agent has not
      // titled the session yet.
      const secondGuidance = (await emitFirst("before_agent_start", {
        systemPrompt: "Base prompt.",
        prompt: "otro mensaje cualquiera"
      })) as { systemPrompt?: string } | undefined;
      assert.match(
        secondGuidance?.systemPrompt ?? "",
        /set_session_title/,
        "mientras siga en título provisional, los turnos siguientes siguen guiando al agente"
      );
      assert.match(
        secondGuidance?.systemPrompt ?? "",
        /Qué falla el watcher/,
        "la guía nombra el título provisional actual para que el agente sepa reemplazarlo"
      );
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(setNameCalls.length, 1);

      // The agent replaces the derived placeholder with a short generated title via the tool.
      const titleTool = registeredTools.find((tool) => tool.name === "set_session_title");
      assert.ok(titleTool, "set_session_title queda registrada en session_start");
      await titleTool.execute("tool-1", { title: "Watcher de Blood" });
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(setNameCalls.includes("Watcher de Blood"));
      assert.equal(published[published.length - 1]?.name, "Watcher de Blood");

      // Once the agent titled the session, subsequent turns stop injecting the reminder.
      const afterTitled = (await emitFirst("before_agent_start", {
        systemPrompt: "Base prompt.",
        prompt: "seguimos con el tema"
      })) as { systemPrompt?: string } | undefined;
      assert.equal(afterTitled, undefined, "una vez titulada por el agente, no vuelve a inyectar el recordatorio");

      // If the session topic shifts substantially, the agent may still update its own title.
      await titleTool.execute("tool-1b", { title: "Migración loon-launch a Blood" });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(published[published.length - 1]?.name, "Migración loon-launch a Blood");

      // Manual rename via Pi (/name) is picked up on next publish.
      currentSessionName = "Blood watcher v2";
      await emit("agent_start");
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(published[published.length - 1]?.name, "Blood watcher v2");

      // After a manual rename, the agent title tool must stay out of the way.
      const callsBefore = setNameCalls.length;
      await titleTool.execute("tool-2", { title: "Otro título" });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(setNameCalls.length, callsBefore, "tras renombrar a mano, la tool no pisa el nombre");
      const afterUserRename = (await emitFirst("before_agent_start", {
        systemPrompt: "Base prompt.",
        prompt: "otro turno tras /name"
      })) as { systemPrompt?: string } | undefined;
      assert.equal(afterUserRename, undefined, "tras /name del usuario, tampoco inyecta guía");

      await emit("session_shutdown");
    } finally {
      // (cierre del primer escenario)
      if (prevUrl === undefined) delete process.env.PI_SYNC_URL;
      else process.env.PI_SYNC_URL = prevUrl;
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

describe("restarted session with an auto-derived stored name", () => {
  it("recomputes the derived title from the transcript and lets the agent retitle on the next turn", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const sessionsDir = mkdtempSync(join(tmpdir(), "pi-restart-title-"));
    mkdirSync(join(sessionsDir, "proj"), { recursive: true });
    writeFileSync(
      join(sessionsDir, "proj", "2026-12-30T10-00-00-000Z_sess-restart-1.jsonl"),
      [
        { type: "session", version: 3, id: "sess-restart-1", timestamp: "2026-12-30T10:00:00.000Z", cwd: "/tmp/port" },
        {
          type: "message",
          id: "u1",
          timestamp: "2026-12-30T10:00:05.000Z",
          message: { role: "user", content: [{ type: "text", text: "quiero que revises cuando sale una nueva version de blood y cuando salga hagas revision minima" }] }
        },
        {
          type: "message",
          id: "a1",
          timestamp: "2026-12-30T10:00:09.000Z",
          message: { role: "assistant", content: [{ type: "text", text: "Lo reviso." }] }
        }
      ]
        .map((line) => JSON.stringify(line))
        .join("\n")
    );

    const published: Array<{ name?: string }> = [];
    const server = http.createServer((req, res) => {
      if (req.url === "/publish" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          try {
            published.push(JSON.parse(body) as { name?: string });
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

    const prev = {
      url: process.env.PI_SYNC_URL,
      host: process.env.PI_SYNC_HOST,
      port: process.env.PI_SYNC_PORT,
      token: process.env.PI_SYNC_TOKEN,
      inbox: process.env.PI_SYNC_INBOX,
      sessionsDir: process.env.PI_SYNC_SESSIONS_DIR
    };
    delete process.env.PI_SYNC_URL;
    process.env.PI_SYNC_HOST = "127.0.0.1";
    process.env.PI_SYNC_PORT = String(port);
    process.env.PI_SYNC_TOKEN = "test-token";
    process.env.PI_SYNC_INBOX = "0";
    process.env.PI_SYNC_SESSIONS_DIR = sessionsDir;

    const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
    let currentSessionName: string | undefined = "Quiero que revises cuando sale una nueva…";
    const setNameCalls: string[] = [];
    const registeredTools: Array<{ name: string; execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }>; details?: Record<string, unknown> }> }> = [];
    const pi = {
      registerTool(tool: (typeof registeredTools)[number]) {
        registeredTools.push(tool);
      },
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
        getSessionId: () => "sess-restart-1",
        getSessionName: () => currentSessionName
      }
    };
    const emitFirst = async (eventName: string, payload: unknown = {}): Promise<unknown> => {
      for (const fn of handlers.get(eventName) ?? []) {
        const result = await fn(payload, ctx);
        if (result !== undefined) return result;
      }
      return undefined;
    };

    try {
      registerExtension(pi as never);
      for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx);
      assert.equal(published[published.length - 1]?.name, "Sale una nueva version", "el título legacy se re-deriva corto al reiniciar");

      const guidance = (await emitFirst("before_agent_start", {
        systemPrompt: "Base prompt.",
        prompt: "otro mensaje"
      })) as { systemPrompt?: string } | undefined;
      assert.match(guidance?.systemPrompt ?? "", /set_session_title/, "sesión reiniciada con título auto-derivado sí recibe la guía");

      const titleTool = registeredTools.find((tool) => tool.name === "set_session_title");
      assert.ok(titleTool);
      await titleTool.execute("tool-1", { title: "Watcher de Blood" });
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(setNameCalls.includes("Watcher de Blood"), "el agente reemplaza el título auto-derivado tras reiniciar");
      assert.equal(published[published.length - 1]?.name, "Watcher de Blood");
    } finally {
      if (prev.url === undefined) delete process.env.PI_SYNC_URL; else process.env.PI_SYNC_URL = prev.url;
      if (prev.host === undefined) delete process.env.PI_SYNC_HOST; else process.env.PI_SYNC_HOST = prev.host;
      if (prev.port === undefined) delete process.env.PI_SYNC_PORT; else process.env.PI_SYNC_PORT = prev.port;
      if (prev.token === undefined) delete process.env.PI_SYNC_TOKEN; else process.env.PI_SYNC_TOKEN = prev.token;
      if (prev.inbox === undefined) delete process.env.PI_SYNC_INBOX; else process.env.PI_SYNC_INBOX = prev.inbox;
      if (prev.sessionsDir === undefined) delete process.env.PI_SYNC_SESSIONS_DIR; else process.env.PI_SYNC_SESSIONS_DIR = prev.sessionsDir;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  it("recognises an auto-derived stored name even when the session has >250 entries", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const sessionsDir = mkdtempSync(join(tmpdir(), "pi-long-restart-title-"));
    mkdirSync(join(sessionsDir, "proj"), { recursive: true });
    const lines: unknown[] = [
      { type: "session", version: 3, id: "sess-long-1", timestamp: "2026-12-09T06:00:00.000Z", cwd: "/tmp/loon-launch" },
      {
        type: "message",
        id: "u-origin",
        timestamp: "2026-12-09T06:01:00.000Z",
        message: { role: "user", content: [{ type: "text", text: "ya esta reparado rdd a ver prosigue" }] }
      }
    ];
    for (let i = 0; i < 240; i++) {
      lines.push({
        type: "message",
        id: `a-${i}`,
        timestamp: new Date(Date.parse("2026-12-09T06:02:00.000Z") + i * 1000).toISOString(),
        message: { role: "assistant", content: [{ type: "text", text: `paso ${i}` }] }
      });
    }
    lines.push({
      type: "message",
      id: "u-late",
      timestamp: "2026-12-31T22:00:00.000Z",
      message: { role: "user", content: [{ type: "text", text: "no pude probar nada a ver dale de vuelta" }] }
    });
    writeFileSync(
      join(sessionsDir, "proj", "2026-12-09T06-00-00-000Z_sess-long-1.jsonl"),
      lines.map((line) => JSON.stringify(line)).join("\n")
    );

    const published: Array<{ name?: string }> = [];
    const server = http.createServer((req, res) => {
      if (req.url === "/publish" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          try {
            published.push(JSON.parse(body) as { name?: string });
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

    const prev = {
      url: process.env.PI_SYNC_URL,
      host: process.env.PI_SYNC_HOST,
      port: process.env.PI_SYNC_PORT,
      token: process.env.PI_SYNC_TOKEN,
      inbox: process.env.PI_SYNC_INBOX,
      sessionsDir: process.env.PI_SYNC_SESSIONS_DIR
    };
    delete process.env.PI_SYNC_URL;
    process.env.PI_SYNC_HOST = "127.0.0.1";
    process.env.PI_SYNC_PORT = String(port);
    process.env.PI_SYNC_TOKEN = "test-token";
    process.env.PI_SYNC_INBOX = "0";
    process.env.PI_SYNC_SESSIONS_DIR = sessionsDir;

    const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
    let currentSessionName: string | undefined = "Ya esta reparado rdd";
    const setNameCalls: string[] = [];
    const registeredTools: Array<{ name: string; execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }>; details?: Record<string, unknown> }> }> = [];
    const pi = {
      registerTool(tool: (typeof registeredTools)[number]) {
        registeredTools.push(tool);
      },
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
      cwd: "/tmp/loon-launch",
      model: { provider: "test", id: "m1" },
      sessionManager: {
        getSessionId: () => "sess-long-1",
        getSessionName: () => currentSessionName
      }
    };
    const emitFirst = async (eventName: string, payload: unknown = {}): Promise<unknown> => {
      for (const fn of handlers.get(eventName) ?? []) {
        const result = await fn(payload, ctx);
        if (result !== undefined) return result;
      }
      return undefined;
    };

    try {
      registerExtension(pi as never);
      for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx);

      const guidance = (await emitFirst("before_agent_start", {
        systemPrompt: "Base prompt.",
        prompt: "sigue con blood"
      })) as { systemPrompt?: string } | undefined;
      assert.match(
        guidance?.systemPrompt ?? "",
        /set_session_title/,
        "sesión larga (>200 entradas) con título auto-derivado antiguo sigue recibiendo guía"
      );

      const titleTool = registeredTools.find((tool) => tool.name === "set_session_title");
      assert.ok(titleTool);
      const result = await titleTool.execute("tool-1", { title: "Migración loon-launch a Blood" });
      assert.equal(result.details?.ignored, undefined, "no debe ignorar set_session_title como si fuera nombre manual");
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(setNameCalls.includes("Migración loon-launch a Blood"));
      assert.equal(published[published.length - 1]?.name, "Migración loon-launch a Blood");
    } finally {
      if (prev.url === undefined) delete process.env.PI_SYNC_URL; else process.env.PI_SYNC_URL = prev.url;
      if (prev.host === undefined) delete process.env.PI_SYNC_HOST; else process.env.PI_SYNC_HOST = prev.host;
      if (prev.port === undefined) delete process.env.PI_SYNC_PORT; else process.env.PI_SYNC_PORT = prev.port;
      if (prev.token === undefined) delete process.env.PI_SYNC_TOKEN; else process.env.PI_SYNC_TOKEN = prev.token;
      if (prev.inbox === undefined) delete process.env.PI_SYNC_INBOX; else process.env.PI_SYNC_INBOX = prev.inbox;
      if (prev.sessionsDir === undefined) delete process.env.PI_SYNC_SESSIONS_DIR; else process.env.PI_SYNC_SESSIONS_DIR = prev.sessionsDir;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(sessionsDir, { recursive: true, force: true });
    }
  });
});
