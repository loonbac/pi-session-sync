import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildBrowserWsProtocols,
  buildBrowserWsUrl,
  connectBrowserSocket,
  extractSseBlocks,
  mapClientPointToViewport
} from "../client/src/lib/browser.js";

describe("mapClientPointToViewport", () => {
  it("maps scaled rendered rect coordinates to remote viewport pixels", () => {
    const point = mapClientPointToViewport(
      350,
      250,
      { left: 100, top: 50, width: 500, height: 400 },
      { width: 1280, height: 800 }
    );
    assert.deepEqual(point, { x: 640, y: 400 });
  });

  it("clamps coordinates outside the image bounds", () => {
    const point = mapClientPointToViewport(
      9999,
      -50,
      { left: 10, top: 10, width: 200, height: 100 },
      { width: 1280, height: 800 }
    );
    assert.deepEqual(point, { x: 1280, y: 0 });
  });
});

describe("extractSseBlocks", () => {
  it("parses complete status and frame SSE blocks while preserving incomplete tail", () => {
    const raw =
      ": keepalive\n\n" +
      'event: status\ndata: {"state":{"kind":"live"}}\n\n' +
      'event: frame\ndata: {"type":"frame","data":"ABC"}\n\n' +
      "event: frame\ndata: {\"partial\":true";
    const { events, rest } = extractSseBlocks(raw);
    assert.equal(events.length, 2);
    assert.equal(events[0]?.event, "status");
    assert.equal(events[1]?.event, "frame");
    assert.ok(rest.includes("partial"));
  });
});

describe("browser WebSocket auth and handshake timeout", () => {
  it("never places the token in the WS URL and encodes it in Sec-WebSocket-Protocol", () => {
    const url = buildBrowserWsUrl({ protocol: "https:", host: "sync.example.com" });
    assert.equal(url, "wss://sync.example.com/browser/ws");
    assert.deepEqual(buildBrowserWsProtocols("   "), ["pi-sync-v1"]);
    const protocols = buildBrowserWsProtocols("tok+/=é");
    assert.equal(protocols[0], "pi-sync-v1");
    assert.ok(protocols[1]?.startsWith("pi-sync-token."));
    const decoded = Buffer.from(protocols[1]!.slice("pi-sync-token.".length), "base64url").toString("utf8");
    assert.equal(decoded, "tok+/=é");
  });

  it("times out stalled handshakes once and invokes onOpen when connected", async () => {
    const originalWs = globalThis.WebSocket;
    const originalWindow = (globalThis as { window?: unknown }).window;
    const instances: FakeWs[] = [];

    class FakeWs {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 3;
      readyState = FakeWs.CONNECTING;
      binaryType = "";
      closed = false;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public url: string, public protocols?: string | string[]) {
        instances.push(this);
      }
      send() {}
      close() {
        this.closed = true;
        this.readyState = FakeWs.CLOSED;
        this.onclose?.();
      }
    }

    (globalThis as { window?: unknown }).window = { location: { protocol: "http:", host: "127.0.0.1:42771" } };
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeWs;
    try {
      let disconnects = 0;
      connectBrowserSocket(
        "secret",
        {
          onStatus: () => {},
          onFrameBlob: () => {},
          onDisconnect: () => {
            disconnects += 1;
          }
        },
        { connectTimeoutMs: 25 }
      );
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(disconnects, 1);
      assert.equal(instances[0]?.closed, true);

      let opened = 0;
      let secondDisconnects = 0;
      const conn = connectBrowserSocket(
        "secret",
        {
          onOpen: () => {
            opened += 1;
          },
          onStatus: () => {},
          onFrameBlob: () => {},
          onDisconnect: () => {
            secondDisconnects += 1;
          }
        },
        { connectTimeoutMs: 25 }
      );
      instances[1]!.readyState = FakeWs.OPEN;
      instances[1]!.onopen?.();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(opened, 1);
      assert.equal(secondDisconnects, 0);
      conn.close();
    } finally {
      (globalThis as { WebSocket?: unknown }).WebSocket = originalWs;
      if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = originalWindow;
    }
  });
});
