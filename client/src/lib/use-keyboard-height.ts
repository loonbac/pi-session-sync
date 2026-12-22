import { useEffect, useRef, useState } from "react";

// Adapted from ios-pwa-keyboard-fix (MIT © 2026 Cristian Bucioaca,
// https://github.com/Crscristi28/ios-pwa-keyboard-fix): pre-lift on
// mousedown plus an 80ms stability filter instead of a per-device
// whitelist. Wired to our in-flow composer (the lift is consumed as a
// translateY, not a fixed bar).

export type KeyboardState =
  | { kind: "idle" }
  | { kind: "open"; height: number; savedHeight: number }
  | { kind: "closed"; savedHeight: number };

export type KeyboardEvent =
  | { type: "settled_open"; height: number }
  | { type: "closed" }
  | { type: "orientation_reset" };

export function transitionKeyboardState(state: KeyboardState, event: KeyboardEvent): KeyboardState {
  switch (event.type) {
    case "settled_open":
      return { kind: "open", height: event.height, savedHeight: event.height };
    case "closed":
      switch (state.kind) {
        case "idle":
          return state;
        case "open":
          return { kind: "closed", savedHeight: state.savedHeight };
        case "closed":
          return state;
      }
    case "orientation_reset":
      return INITIAL_KEYBOARD_STATE;
  }
}

export function useKeyboardHeight() {
  const [state, setState] = useState<KeyboardState>(INITIAL_KEYBOARD_STATE);
  const stateRef = useRef<KeyboardState>(INITIAL_KEYBOARD_STATE);

  const commit = (event: KeyboardEvent) => {
    const next = transitionKeyboardState(stateRef.current, event);
    stateRef.current = next;
    setState(next);
  };

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    let baselineHeight = window.innerHeight;
    let stabilityTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingValue = 0;

    const handleResize = () => {
      const calculatedHeight = baselineHeight - viewport.height;

      // Closing the keyboard reacts instantly, no stability check.
      if (calculatedHeight < 30) {
        if (stabilityTimer) {
          clearTimeout(stabilityTimer);
          stabilityTimer = null;
        }
        commit({ type: "closed" });
        return;
      }

      // Each new resize within STABILITY_MS restarts the timer.
      pendingValue = calculatedHeight;
      if (stabilityTimer) clearTimeout(stabilityTimer);
      stabilityTimer = setTimeout(() => {
        commit({ type: "settled_open", height: pendingValue });
      }, STABILITY_MS);
    };

    // A height learned in portrait is meaningless in landscape and
    // vice versa: drop everything and re-baseline once iOS settles.
    const handleOrientationChange = () => {
      if (stabilityTimer) {
        clearTimeout(stabilityTimer);
        stabilityTimer = null;
      }
      pendingValue = 0;
      commit({ type: "orientation_reset" });
      setTimeout(() => {
        baselineHeight = window.innerHeight;
      }, 200);
    };

    viewport.addEventListener("resize", handleResize);
    viewport.addEventListener("scroll", handleResize);
    window.addEventListener("orientationchange", handleOrientationChange);
    return () => {
      if (stabilityTimer) clearTimeout(stabilityTimer);
      viewport.removeEventListener("resize", handleResize);
      viewport.removeEventListener("scroll", handleResize);
      window.removeEventListener("orientationchange", handleOrientationChange);
    };
  }, []);

  // Called from onMouseDown, BEFORE focus fires. Only acts while the
  // keyboard is currently open — otherwise a tap with no keyboard behind
  // it would lift the bar for nothing.
  const triggerPreLift = () => {
    const current = stateRef.current;
    if (current.kind === "open" && current.savedHeight > 0) {
      setState({ kind: "open", height: current.savedHeight, savedHeight: current.savedHeight });
    }
  };

  return {
    keyboardHeight: state.kind === "open" ? state.height : 0,
    isKeyboardVisible: state.kind === "open",
    triggerPreLift,
  };
}

// Only commits a height when iOS reports the same value for STABILITY_MS:
// transient mid-transition readings (text ↔ emoji, mid-frame artifacts)
// never land, only the value iOS finally settles on.
const STABILITY_MS = 80;
const INITIAL_KEYBOARD_STATE: KeyboardState = { kind: "idle" };
