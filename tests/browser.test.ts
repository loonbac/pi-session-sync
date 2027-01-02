import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createSyncServer } from "../src/sync/server.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import {
  BrowserBridgeError,
  createBrowserBridge,
  normalizeBrowserUrl,
  type BrowserStreamEvent,
  type BrowserWebSocket
} from "../src/sync/browser.js";

interface FakeCdpCommand {
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

function createFakeCdpSocket() {
  const sent: FakeCdpCommand[] = [];
  const listeners: Record<string, Array<(arg?: unknown) => void>> = {
    open: [],
    message: [],
    close: [],
    error: []
  };
  let targets: Array<{ targetId: string; type: string; url: string; title: string }> = [
    { targetId: "t-1", type: "page", url: "https://example.com/", title: "Example Domain" }
  ];
  let tabSeq = 2;

  const socket: BrowserWebSocket & {
    emitMessage: (payload: Record<string, unknown>) => void;
    emitClose: () => void;
    sent: FakeCdpCommand[];
  } = {
    readyState: 1,
    sent,
    addEventListener(type: string, listener: (arg?: unknown) => void) {
      listeners[type]?.push(listener);
      if (type === "open") {
        queueMicrotask(() => listener());
      }
    },
    send(raw: string) {
      const cmd = JSON.parse(raw) as FakeCdpCommand;
      sent.push(cmd);
      let result: Record<string, unknown> = {};
      switch (cmd.method) {
        case "Target.getTargets":
          result = { targetInfos: targets };
          break;
        case "Target.createTarget": {
          const targetId = `t-${tabSeq++}`;
          const url = typeof cmd.params.url === "string" ? cmd.params.url : "about:blank";
          targets.push({ targetId, type: "page", url, title: url });
          result = { targetId };
          break;
        }
        case "Target.closeTarget": {
          const targetId = String(cmd.params.targetId ?? "");
          targets = targets.filter((t) => t.targetId !== targetId);
          result = { success: true };
          break;
        }
        case "Target.attachToTarget":
          result = { sessionId: `sess-${String(cmd.params.targetId ?? "")}` };
          break;
        case "Page.navigate": {
          const url = String(cmd.params.url ?? "about:blank");
          const active = targets.find((t) => `sess-${t.targetId}` === cmd.sessionId);
          if (active) {
            active.url = url;
            active.title = `Title: ${url}`;
          }
          result = { frameId: "f-1" };
          break;
        }
        case "Page.captureScreenshot":
          result = { data: "FAKE_JPEG_BASE64" };
          break;
        default:
          result = {};
      }
      queueMicrotask(() => {
        for (const fn of listeners.message) {
          fn({ data: JSON.stringify({ id: cmd.id, result }) });
        }
      });
    },
    close() {
      for (const fn of listeners.close) fn();
    },
    emitMessage(payload: Record<string, unknown>) {
      for (const fn of listeners.message) {
        fn({ data: JSON.stringify(payload) });
      }
    },
    emitClose() {
      for (const fn of listeners.close) fn();
    }
  };
  return socket;
}

describe("normalizeBrowserUrl", () => {
  it("normalizes bare domains and host:port to http(s) and allows about:blank", () => {
    assert.equal(normalizeBrowserUrl("example.com"), "https://example.com/");
    assert.equal(normalizeBrowserUrl("localhost:3000"), "http://localhost:3000/");
    assert.equal(normalizeBrowserUrl("app.example.com:8443/dash"), "https://app.example.com:8443/dash");
    assert.equal(normalizeBrowserUrl("http://localhost:3000/app"), "http://localhost:3000/app");
    assert.equal(normalizeBrowserUrl("about:blank"), "about:blank");
  });

  it("rejects empty or non-http(s) schemes", () => {
    assert.throws(() => normalizeBrowserUrl("   "), BrowserBridgeError);
    assert.throws(() => normalizeBrowserUrl("javascript:alert(1)"), BrowserBridgeError);
    assert.throws(() => normalizeBrowserUrl("file:///etc/passwd"), BrowserBridgeError);
  });
});

describe("createBrowserBridge", () => {
  it("reports disabled state when cdpUrl is omitted", async () => {
    const bridge = createBrowserBridge();
    assert.equal(bridge.enabled, false);
    assert.equal(bridge.getStatus().state.kind, "disabled");
    await assert.rejects(
      () => bridge.navigate({ kind: "goto", url: "https://example.com" }),
      (error: unknown) => error instanceof BrowserBridgeError && error.code === "disabled"
    );
    bridge.dispose();
  });

  it("connects on subscribe, starts screencast, acks frames, and stops screencast when idle", async () => {
    const socket = createFakeCdpSocket();
    const bridge = createBrowserBridge({
      cdpUrl: "ws://127.0.0.1:9222/",
      createWebSocket: () => socket
    });
    const events: BrowserStreamEvent[] = [];
    const unsubscribe = bridge.subscribe((event) => events.push(event));

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bridge.getStatus().state.kind, "live");
    assert.ok(socket.sent.some((cmd) => cmd.method === "Page.startScreencast"));

    socket.emitMessage({
      method: "Page.screencastFrame",
      sessionId: "sess-t-1",
      params: {
        data: "LIVE_FRAME_DATA",
        sessionId: 7,
        metadata: { deviceWidth: 1280, deviceHeight: 800 }
      }
    });
    await new Promise((r) => setTimeout(r, 15));

    const ack = socket.sent.find((cmd) => cmd.method === "Page.screencastFrameAck");
    assert.deepEqual(ack?.params, { sessionId: 7 });
    assert.ok(events.some((ev) => ev.type === "frame" && ev.data === "LIVE_FRAME_DATA"));

    unsubscribe();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(socket.sent.some((cmd) => cmd.method === "Page.stopScreencast"));
    bridge.dispose();
  });

  it("navigates, dispatches mouse/wheel/key input, and manages tabs", async () => {
    const socket = createFakeCdpSocket();
    const bridge = createBrowserBridge({
      cdpUrl: "ws://127.0.0.1:9222/",
      createWebSocket: () => socket
    });

    const navStatus = await bridge.navigate({ kind: "goto", url: "news.ycombinator.com" });
    assert.equal(navStatus.state.kind, "live");
    assert.equal(navStatus.state.url, "https://news.ycombinator.com/");

    await bridge.dispatchInput({ kind: "mouse", eventType: "mousePressed", x: 100.4, y: 200.6 });
    await bridge.dispatchInput({ kind: "wheel", x: 100, y: 200, deltaX: 0, deltaY: 120 });
    await bridge.dispatchInput({ kind: "key", eventType: "keyDown", key: "Enter" });

    assert.ok(
      socket.sent.some(
        (cmd) => cmd.method === "Input.dispatchMouseEvent" && cmd.params.type === "mousePressed" && cmd.params.x === 100
      )
    );
    assert.ok(
      socket.sent.some(
        (cmd) => cmd.method === "Input.dispatchMouseEvent" && cmd.params.type === "mouseWheel" && cmd.params.deltaY === 120
      )
    );
    assert.ok(
      socket.sent.some(
        (cmd) => cmd.method === "Input.dispatchKeyEvent" && cmd.params.key === "Enter"
      )
    );

    const afterNewTab = await bridge.manageTab({ kind: "new", url: "https://example.org" });
    assert.equal(afterNewTab.state.kind, "live");
    assert.equal(afterNewTab.state.tabs.length, 2);
    assert.equal(afterNewTab.state.targetId, "t-2");

    const afterClose = await bridge.manageTab({ kind: "close", targetId: "t-2" });
    assert.equal(afterClose.state.kind, "live");
    assert.equal(afterClose.state.tabs.length, 1);
    assert.equal(afterClose.state.targetId, "t-1");

    bridge.dispose();
  });
});

describe("sync server /browser/* routes", () => {
  it("enforces auth, reports status, navigates, and streams SSE frames", async () => {
    const socket = createFakeCdpSocket();
    const bridge = createBrowserBridge({
      cdpUrl: "ws://127.0.0.1:9222/",
      createWebSocket: () => socket
    });
    const server = createSyncServer({
      registry: createSessionRegistry(),
      token: "test-token",
      browserBridge: bridge
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    try {
      const unauth = await fetch(`${base}/browser/status`);
      assert.equal(unauth.status, 401);

      const authHeaders = { Authorization: "Bearer test-token" };
      const statusRes = await fetch(`${base}/browser/status`, { headers: authHeaders });
      assert.equal(statusRes.status, 200);
      const statusBody = (await statusRes.json()) as { state: { kind: string } };
      assert.equal(statusBody.state.kind, "disconnected");

      const navRes = await fetch(`${base}/browser/navigate`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ kind: "goto", url: "example.com" })
      });
      assert.equal(navRes.status, 200);
      const navBody = (await navRes.json()) as { state: { kind: string; url?: string } };
      assert.equal(navBody.state.kind, "live");
      assert.equal(navBody.state.url, "https://example.com/");

      const badUrlRes = await fetch(`${base}/browser/navigate`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ kind: "goto", url: "javascript:alert(1)" })
      });
      assert.equal(badUrlRes.status, 400);

      const inputRes = await fetch(`${base}/browser/input`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ kind: "mouse", eventType: "mousePressed", x: 50, y: 80 })
      });
      assert.equal(inputRes.status, 200);

      const controller = new AbortController();
      const streamRes = await fetch(`${base}/browser/stream`, {
        headers: authHeaders,
        signal: controller.signal
      });
      assert.equal(streamRes.status, 200);
      const reader = streamRes.body!.getReader();
      const firstChunk = await reader.read();
      const text = new TextDecoder().decode(firstChunk.value);
      assert.ok(text.includes("event: status"));
      controller.abort();
      await reader.cancel().catch(() => undefined);

      // WebSocket /browser/ws: rejects unauthenticated and query tokens, authenticates via subprotocol
      for (const badUrl of [
        `ws://127.0.0.1:${port}/browser/ws`,
        `ws://127.0.0.1:${port}/browser/ws?token=test-token`
      ]) {
        await new Promise<void>((resolve, reject) => {
          const badWs = new WebSocket(badUrl);
          badWs.onerror = () => resolve();
          badWs.onopen = () => {
            badWs.close();
            reject(new Error(`expected ${badUrl} to fail`));
          };
        });
      }

      const receivedBinary: Buffer[] = [];
      const receivedText: string[] = [];
      const goodWs = new WebSocket(`ws://127.0.0.1:${port}/browser/ws`, [
        "pi-sync-v1",
        `pi-sync-token.${Buffer.from("test-token", "utf8").toString("base64url")}`
      ]);
      goodWs.binaryType = "arraybuffer";
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS test timeout")), 5000);
        goodWs.onopen = () => {
          goodWs.send(
            JSON.stringify({
              type: "input",
              input: { kind: "mouse", eventType: "mouseMoved", x: 42, y: 84 }
            })
          );
          socket.emitMessage({
            method: "Page.screencastFrame",
            sessionId: "sess-t-1",
            params: {
              data: Buffer.from("JPEG_BYTES").toString("base64"),
              sessionId: 99,
              metadata: { deviceWidth: 1280, deviceHeight: 800 }
            }
          });
        };
        goodWs.onmessage = (ev) => {
          if (typeof ev.data === "string") {
            receivedText.push(ev.data);
          } else {
            receivedBinary.push(Buffer.from(ev.data as ArrayBuffer));
          }
          if (receivedText.length > 0 && receivedBinary.some((b) => b.toString("utf8") === "JPEG_BYTES")) {
            clearTimeout(timer);
            goodWs.close();
            resolve();
          }
        };
        goodWs.onerror = () => {
          clearTimeout(timer);
          reject(new Error("WS error"));
        };
      });
      assert.ok(receivedText.some((t) => t.includes('"type":"status"')));
      assert.ok(receivedBinary.some((b) => b.toString("utf8") === "JPEG_BYTES"));
      for (let i = 0; i < 20; i++) {
        if (
          socket.sent.some(
            (cmd) => cmd.method === "Input.dispatchMouseEvent" && cmd.params.type === "mouseMoved" && cmd.params.x === 42
          )
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(
        socket.sent.some(
          (cmd) => cmd.method === "Input.dispatchMouseEvent" && cmd.params.type === "mouseMoved" && cmd.params.x === 42
        )
      );
    } finally {
      bridge.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

