import test from "node:test";
import assert from "node:assert/strict";
import { transitionKeyboardState, type KeyboardState } from "../client/src/lib/use-keyboard-height.ts";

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
