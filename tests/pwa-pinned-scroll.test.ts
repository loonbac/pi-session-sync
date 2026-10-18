import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isPinnedToBottom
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
// Structural tests: verifying chat.tsx wiring of requestAnimationFrame and scroll listener
// ---------------------------------------------------------------------------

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

test("structural: chat.tsx reafirma el fondo por frame con requestAnimationFrame cuando está pinned", () => {
  const chat = source("client/src/chat.tsx");
  assert.match(chat, /requestAnimationFrame/, "chat.tsx usa requestAnimationFrame");
  assert.match(
    chat,
    /pinnedRef\.current[\s\S]{0,120}scrollTop\s*=\s*\w+\.scrollHeight/,
    "guarda con pinnedRef.current antes de tocar scrollTop"
  );
  assert.doesNotMatch(
    chat,
    /sentinelRef|attachPinnedScrollObserver/,
    "ya no menciona sentinelRef ni attachPinnedScrollObserver"
  );
});
