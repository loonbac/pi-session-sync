import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { isEditableElement, transitionKeyboardState, type KeyboardState } from "../client/src/lib/use-keyboard-height.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("transitionKeyboardState: idle -> settled_open -> closed -> settled_open", () => {
  const idle: KeyboardState = { kind: "idle" };
  assert.deepEqual(transitionKeyboardState(idle, { type: "closed" }), idle);

  const open1 = transitionKeyboardState(idle, { type: "settled_open", height: 320 });
  assert.deepEqual(open1, { kind: "open", height: 320, savedHeight: 320 });

  const closed = transitionKeyboardState(open1, { type: "closed" });
  assert.deepEqual(closed, { kind: "closed", savedHeight: 320 });
  assert.deepEqual(transitionKeyboardState(closed, { type: "closed" }), closed);

  const open2 = transitionKeyboardState(closed, { type: "settled_open", height: 290 });
  assert.deepEqual(open2, { kind: "open", height: 290, savedHeight: 290 });
});

test("transitionKeyboardState: orientation_reset clears savedHeight from every state", () => {
  assert.deepEqual(transitionKeyboardState({ kind: "idle" }, { type: "orientation_reset" }), { kind: "idle" });
  assert.deepEqual(
    transitionKeyboardState({ kind: "open", height: 300, savedHeight: 300 }, { type: "orientation_reset" }),
    { kind: "idle" }
  );
  assert.deepEqual(
    transitionKeyboardState({ kind: "closed", savedHeight: 300 }, { type: "orientation_reset" }),
    { kind: "idle" }
  );
});

test("isEditableElement recognizes text inputs, textareas, and contentEditable elements", () => {
  assert.equal(isEditableElement(null), false);
  assert.equal(isEditableElement({ tagName: "BUTTON" } as unknown as Element), false);
  assert.equal(isEditableElement({ tagName: "TEXTAREA" } as unknown as Element), true);
  assert.equal(isEditableElement({ tagName: "input" } as unknown as Element), true);
  assert.equal(isEditableElement({ tagName: "DIV", isContentEditable: true } as unknown as Element), true);
});

test("use-keyboard-height resets stranded lift on focusout, visibilitychange, and mid-dismissal resize", () => {
  const src = readFileSync(join(repoRoot, "client", "src", "lib", "use-keyboard-height.ts"), "utf8");
  assert.match(src, /addEventListener\("focusout", handleFocusOut\)/, "resetea al perder foco si iOS omitió el último resize");
  assert.match(src, /addEventListener\("focusin", handleFocusIn\)/, "cancela el cierre si el foco volvió a un input");
  assert.match(src, /addEventListener\("visibilitychange", handleVisibilityChange\)/, "reconcilia al volver a la PWA");
  assert.match(src, /if \(!isEditableElement\(document\.activeElement\)\)/, "no reabre el teclado tras perder foco");
});
