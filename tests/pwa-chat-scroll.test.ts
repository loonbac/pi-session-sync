import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

// ---------------------------------------------------------------------------
// Structural tests: verifying chat.tsx implementation of S3
// ---------------------------------------------------------------------------

test("S3 structural: chat.tsx splits auto-scroll into distinct smooth and instant effects", () => {
  const chat = source("chat.tsx");

  // Old unified effect must be eliminated
  assert.doesNotMatch(
    chat,
    /\[\s*entries\.length\s*,\s*echoes\.length\s*,\s*partialEntry\?\.text\s*\]/,
    "el efecto combinado viejo fue eliminado"
  );

  // Smooth scroll effect for confirmed entries and echoes
  const smoothMatch = chat.match(
    /useEffect\(\s*\(\)\s*=>\s*\{[\s\S]*?behavior:\s*["']smooth["'][\s\S]*?\},\s*\[([\s\S]*?)\]\s*\)/
  );
  assert.ok(smoothMatch, "existe un useEffect con behavior: 'smooth'");
  const smoothDeps = smoothMatch[1].replace(/\s+/g, "");
  assert.ok(
    smoothDeps.includes("entries.length") && smoothDeps.includes("echoes.length"),
    "el efecto smooth depende de entries.length y echoes.length"
  );
  assert.ok(
    !smoothDeps.includes("partialEntry"),
    "el efecto smooth NO depende de partialEntry para evitar tiesura durante streaming"
  );

  // Instant scroll effect for live partial text changes
  const instantMatch = chat.match(
    /useEffect\(\s*\(\)\s*=>\s*\{[\s\S]*?behavior:\s*["']auto["'][\s\S]*?\},\s*\[([\s\S]*?)\]\s*\)/
  );
  assert.ok(instantMatch, "existe un useEffect con behavior: 'auto' para el parcial en vivo");
  const instantDeps = instantMatch[1].replace(/\s+/g, "");
  assert.ok(
    instantDeps.includes("partialEntry?.text") || instantDeps.includes("partialEntry.text"),
    "el efecto instantáneo depende del texto del parcial en vivo"
  );
});

test("S3 structural: partial streaming updates never trigger behavior smooth", () => {
  const chat = source("chat.tsx");

  // Find all useEffect blocks in chat.tsx
  const effectRegex = /useEffect\(\s*\(\)\s*=>\s*\{([\s\S]*?)\},\s*\[([\s\S]*?)\]\s*\)/g;
  let match: RegExpExecArray | null;
  let foundInstant = false;
  let foundSmooth = false;

  while ((match = effectRegex.exec(chat)) !== null) {
    const body = match[1];
    const deps = match[2];

    if (deps.includes("partialEntry")) {
      assert.doesNotMatch(body, /behavior:\s*["']smooth["']/, "partialEntry no debe invocar behavior: 'smooth'");
      assert.match(body, /behavior:\s*["']auto["']/, "partialEntry debe invocar behavior: 'auto'");
      foundInstant = true;
    }

    if (body.includes('behavior: "smooth"') || body.includes("behavior: 'smooth'")) {
      assert.doesNotMatch(deps, /partialEntry/, "el efecto smooth no debe listar partialEntry en dependencias");
      foundSmooth = true;
    }
  }

  assert.ok(foundInstant, "se encontró el efecto instantáneo de partialEntry");
  assert.ok(foundSmooth, "se encontró el efecto smooth para confirmados");
});

test("S3 structural: keyboard padding and scroll-to-max behavior is preserved", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /paddingBottom:\s*keyboardHeight/, "el puerto mantiene el padding del teclado");
  assert.match(
    chat,
    /isKeyboardVisible[\s\S]{0,200}msgsRef\.current\.scrollTop\s*=\s*msgsRef\.current\.scrollHeight/,
    "al levantar el teclado mantiene el scroll al fondo inmediato"
  );
});

test("S3 structural: el composer no reserva el inset del home indicator con el teclado abierto", () => {
  const chat = source("chat.tsx");
  // Técnica de la guía de teclado de iOS: con el teclado arriba ese inset es
  // espacio muerto encima de él, así que se anula mientras el teclado está
  // abierto y vuelve cuando se cierra.
  assert.match(
    chat,
    /paddingBottom:\s*keyboardHeight > 0 \? "0\.5rem" : "max\(0\.5rem, env\(safe-area-inset-bottom\)\)"/,
    "el inset se anula con el teclado abierto"
  );
});

// ---------------------------------------------------------------------------
// Unit tests: behavioral simulation of scroll dispatch logic
// ---------------------------------------------------------------------------

interface MockElement {
  scrollHeight: number;
  scrollTop: number;
  calls: Array<{ top: number; behavior: "auto" | "smooth" }>;
  scrollTo(options: { top: number; behavior: "auto" | "smooth" }): void;
}

function createMockElement(initialHeight = 1000): MockElement {
  const el: MockElement = {
    scrollHeight: initialHeight,
    scrollTop: 0,
    calls: [],
    scrollTo(options) {
      el.calls.push(options);
      el.scrollTop = options.top;
    }
  };
  return el;
}

/**
 * Simulator for ChatView's dual-effect scroll behavior.
 * Mirrors the exact reactive dependencies and execution of chat.tsx:
 * - Effect 1: [entries.length, echoes.length] -> scrollTo({ top: scrollHeight, behavior: "smooth" })
 * - Effect 2: [partialEntry?.text] -> scrollTo({ top: scrollHeight, behavior: "auto" })
 */
class ChatScrollSimulator {
  private element: MockElement;
  private prevEntriesLength = 0;
  private prevEchoesLength = 0;
  private prevPartialText: string | undefined = undefined;

  constructor(element: MockElement) {
    this.element = element;
  }

  render(state: { entriesCount: number; echoesCount: number; partialText?: string }) {
    // Effect 1: smooth scroll on confirmed entries or local echoes added
    if (
      state.entriesCount !== this.prevEntriesLength ||
      state.echoesCount !== this.prevEchoesLength
    ) {
      this.element.scrollTo({ top: this.element.scrollHeight, behavior: "smooth" });
      this.prevEntriesLength = state.entriesCount;
      this.prevEchoesLength = state.echoesCount;
    }

    // Effect 2: instant auto scroll on live partial text change
    if (state.partialText !== this.prevPartialText) {
      if (state.partialText) {
        this.element.scrollTo({ top: this.element.scrollHeight, behavior: "auto" });
      }
      this.prevPartialText = state.partialText;
    }
  }
}

test("S3 unit: adding confirmed entries triggers smooth scroll", () => {
  const el = createMockElement();
  const sim = new ChatScrollSimulator(el);

  // Initial state (e.g. initial load)
  sim.render({ entriesCount: 2, echoesCount: 0 });
  assert.equal(el.calls.length, 1);
  assert.deepEqual(el.calls[0], { top: 1000, behavior: "smooth" });

  // Adding confirmed entry
  el.scrollHeight = 1200;
  sim.render({ entriesCount: 3, echoesCount: 0 });
  assert.equal(el.calls.length, 2);
  assert.deepEqual(el.calls[1], { top: 1200, behavior: "smooth" });
});

test("S3 unit: adding local echo triggers smooth scroll", () => {
  const el = createMockElement();
  const sim = new ChatScrollSimulator(el);

  sim.render({ entriesCount: 1, echoesCount: 0 });
  assert.equal(el.calls.length, 1);

  // User sends a message -> echo added
  el.scrollHeight = 1100;
  sim.render({ entriesCount: 1, echoesCount: 1 });
  assert.equal(el.calls.length, 2);
  assert.deepEqual(el.calls[1], { top: 1100, behavior: "smooth" });
});

test("S3 unit: live partial streaming updates use instant auto scroll, never smooth", () => {
  const el = createMockElement();
  const sim = new ChatScrollSimulator(el);

  // Ready with existing conversation
  sim.render({ entriesCount: 2, echoesCount: 0 });
  assert.equal(el.calls.length, 1);
  assert.equal(el.calls[0].behavior, "smooth");

  // Streaming deltas arrive: "H", "Hola", "Hola usuario", "Hola usuario, cómo"
  const deltas = ["H", "Hola", "Hola usuario", "Hola usuario, cómo"];
  for (const delta of deltas) {
    el.scrollHeight += 20;
    sim.render({ entriesCount: 2, echoesCount: 0, partialText: delta });
    const lastCall = el.calls[el.calls.length - 1];
    assert.equal(lastCall.behavior, "auto", `delta "${delta}" debe usar scroll instantáneo 'auto'`);
    assert.equal(lastCall.top, el.scrollHeight);
  }

  // During streaming, count calls: exactly 1 smooth (initial), 4 auto (deltas)
  const smoothCalls = el.calls.filter((c) => c.behavior === "smooth");
  const autoCalls = el.calls.filter((c) => c.behavior === "auto");
  assert.equal(smoothCalls.length, 1, "ningún smooth adicional durante streaming");
  assert.equal(autoCalls.length, 4, "todos los deltas usaron auto");
});

test("S3 unit: completing a stream transitions to smooth scroll without auto conflict", () => {
  const el = createMockElement();
  const sim = new ChatScrollSimulator(el);

  sim.render({ entriesCount: 1, echoesCount: 0 });
  el.scrollHeight = 1050;
  sim.render({ entriesCount: 1, echoesCount: 0, partialText: "Streaming in progress..." });

  const callsBeforeComplete = el.calls.length;

  // Stream finishes: partial is cleared (null), committed entry is appended to entries
  el.scrollHeight = 1200;
  sim.render({ entriesCount: 2, echoesCount: 0, partialText: undefined });

  // Only the smooth scroll for the committed entry should fire
  assert.equal(el.calls.length, callsBeforeComplete + 1);
  assert.deepEqual(el.calls[el.calls.length - 1], { top: 1200, behavior: "smooth" });
});
