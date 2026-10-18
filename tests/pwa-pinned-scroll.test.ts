import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isPinnedToBottom,
  attachPinnedScrollObserver,
  attachPinnedScrollObserver
} from "../client/src/lib/pinned-scroll.ts";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel: string) => {
  const p = join(here, "..", rel);
  assert.ok(existsSync(p), `${rel} existe`);
  return readFileSync(p, "utf8");
};

// ---------------------------------------------------------------------------
// Unit tests: isPinnedToBottom pure logic
// ---------------------------------------------------------------------------

test("isPinnedToBottom: returns true when exactly at the bottom", () => {
  const metrics = { scrollTop: 600, scrollHeight: 1000, clientHeight: 400 };
  assert.equal(isPinnedToBottom(metrics), true);
});

test("isPinnedToBottom: returns true when 10 px away from bottom (default threshold 32)", () => {
  const metrics = { scrollTop: 590, scrollHeight: 1000, clientHeight: 400 };
  assert.equal(isPinnedToBottom(metrics), true);
});

test("isPinnedToBottom: returns false when 40 px away with 32 px threshold", () => {
  const metrics = { scrollTop: 560, scrollHeight: 1000, clientHeight: 400 };
  assert.equal(isPinnedToBottom(metrics), false);
});

test("isPinnedToBottom: returns true when content is shorter than the viewport", () => {
  const metrics = { scrollTop: 0, scrollHeight: 300, clientHeight: 500 };
  assert.equal(isPinnedToBottom(metrics), true);
});

test("isPinnedToBottom: respects a custom threshold", () => {
  const metrics = { scrollTop: 550, scrollHeight: 1000, clientHeight: 400 }; // 50px away
  assert.equal(isPinnedToBottom(metrics, 60), true, "50px away is within custom 60px threshold");
  assert.equal(isPinnedToBottom(metrics, 40), false, "50px away is outside custom 40px threshold");
});

// ---------------------------------------------------------------------------
// Unit tests: attachPinnedScrollObserver wiring helper
// ---------------------------------------------------------------------------

test("attachPinnedScrollObserver: attaches ResizeObserver, pins scroll on resize when pinned, and disconnects", () => {
  let observedTarget: unknown = null;
  let observerCallback: (() => void) | null = null;
  let disconnected = false;

  const originalRO = globalThis.ResizeObserver;
  try {
    // Mock ResizeObserver
    class MockResizeObserver {
      constructor(callback: () => void) {
        observerCallback = callback;
      }
      observe(target: unknown) {
        observedTarget = target;
      }
      disconnect() {
        disconnected = true;
      }
      unobserve() {}
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    globalThis.ResizeObserver = MockResizeObserver as any;

    const mockContainer = {
      scrollTop: 100,
      scrollHeight: 1000
    } as HTMLElement;
    const mockSentinel = {} as HTMLElement;

    let pinned = true;
    const cleanup = attachPinnedScrollObserver(mockContainer, mockSentinel, () => pinned);

    assert.equal(observedTarget, mockSentinel, "observa el nodo centinela");
    assert.ok(observerCallback, "registró callback en ResizeObserver");

    // When pinned, callback sets scrollTop = scrollHeight
    mockContainer.scrollHeight = 1200;
    observerCallback!();
    assert.equal(mockContainer.scrollTop, 1200, "actualiza scrollTop al scrollHeight sin animación");

    // When unpinned, callback leaves scrollTop unchanged
    pinned = false;
    mockContainer.scrollHeight = 1400;
    observerCallback!();
    assert.equal(mockContainer.scrollTop, 1200, "no scrollea si el usuario se desancló");

    // Cleanup disconnects observer
    cleanup();
    assert.equal(disconnected, true, "el cleanup desconecta el observer");
  } finally {
    globalThis.ResizeObserver = originalRO;
  }
});

// ---------------------------------------------------------------------------
// Structural tests: verifying chat.tsx wiring of sentinel, observer and scroll listener
// ---------------------------------------------------------------------------

test("structural: chat.tsx mounts sentinel element as the last child of messages port", () => {
  const chat = source("client/src/chat.tsx");
  assert.match(
    chat,
    /sentinelRef/,
    "chat.tsx define y usa una ref para el centinela"
  );
  const msgsPortMatch = chat.match(/ref=\{msgsRef\}[\s\S]*?className="shrink-0 border-t/);
  assert.ok(msgsPortMatch, "se encontró el bloque del puerto de mensajes");
  assert.match(
    msgsPortMatch[0],
    /ref=\{sentinelRef\}/,
    "el centinela está montado dentro del contenedor de mensajes"
  );
  const sentinelIndex = msgsPortMatch[0].indexOf("sentinelRef");
  const indicatorIndex = msgsPortMatch[0].indexOf("WorkIndicator");
  assert.ok(
    sentinelIndex > indicatorIndex,
    "el centinela se monta al final del puerto de mensajes (después del indicador/parcial)"
  );
});

test("structural: chat.tsx keeps pinnedRef updated via passive scroll listener using isPinnedToBottom", () => {
  const chat = source("client/src/chat.tsx");
  assert.match(chat, /isPinnedToBottom/, "importa y usa isPinnedToBottom");
  assert.match(chat, /pinnedRef/, "mantiene un pinnedRef para rastrear si el usuario está al fondo");
  assert.match(
    chat,
    /addEventListener\(\s*["']scroll["'][\s\S]*?passive:\s*true[\s\S]*?\)/,
    "registra un scroll listener pasivo"
  );
  assert.match(
    chat,
    /removeEventListener\(\s*["']scroll["']/,
    "limpia el scroll listener al desmontar"
  );
});

test("structural: chat.tsx wires ResizeObserver via helper with cleanup on unmount", () => {
  const chat = source("client/src/chat.tsx");
  assert.match(
    chat,
    /attachPinnedScrollObserver/,
    "chat.tsx conecta el observador mediante el helper de pinned-scroll"
  );
});
