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

export function isEditableElement(el: Element | null | undefined): boolean {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === "TEXTAREA" || tag === "INPUT") return true;
  return Boolean((el as HTMLElement).isContentEditable);
}

export function useKeyboardHeight() {
  const [state, setState] = useState<KeyboardState>(INITIAL_KEYBOARD_STATE);
  const stateRef = useRef<KeyboardState>(INITIAL_KEYBOARD_STATE);
  const baselineRef = useRef<number>(0);

  const commit = (event: KeyboardEvent) => {
    const next = transitionKeyboardState(stateRef.current, event);
    stateRef.current = next;
    setState(next);
  };

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    let baselineHeight = Math.max(window.innerHeight, viewport.height);
    baselineRef.current = baselineHeight;
    let stabilityTimer: ReturnType<typeof setTimeout> | null = null;
    let focusOutTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingValue = 0;

    const clearTimers = () => {
      if (stabilityTimer) {
        clearTimeout(stabilityTimer);
        stabilityTimer = null;
      }
      if (focusOutTimer) {
        clearTimeout(focusOutTimer);
        focusOutTimer = null;
      }
    };

    const closeNow = () => {
      if (stabilityTimer) {
        clearTimeout(stabilityTimer);
        stabilityTimer = null;
      }
      pendingValue = 0;
      commit({ type: "closed" });
    };

    const handleResize = () => {
      if (!isEditableElement(document.activeElement) && viewport.height > baselineHeight) {
        baselineHeight = viewport.height;
        baselineRef.current = baselineHeight;
      }
      const calculatedHeight = baselineHeight - viewport.height;

      // Closing the keyboard reacts instantly, no stability check.
      if (calculatedHeight < 30) {
        if (!isEditableElement(document.activeElement)) {
          baselineHeight = Math.max(window.innerHeight, viewport.height);
          baselineRef.current = baselineHeight;
        }
        closeNow();
        return;
      }

      // If focus already left every text input, do not re-open on mid-dismissal frames.
      if (!isEditableElement(document.activeElement)) {
        return;
      }

      // Each new resize within STABILITY_MS restarts the timer.
      pendingValue = calculatedHeight;
      if (stabilityTimer) clearTimeout(stabilityTimer);
      stabilityTimer = setTimeout(() => {
        stabilityTimer = null;
        if (!isEditableElement(document.activeElement)) {
          closeNow();
          return;
        }
        commit({ type: "settled_open", height: pendingValue });
      }, STABILITY_MS);
    };

    // On iOS Safari standalone PWAs, dismissing the keyboard (e.g. after tapping
    // Send or blurring the textarea) can miss the final visualViewport.resize event,
    // leaving the prompt bar stranded mid-screen. When no editable element has
    // focus after the animation settles, always reset to closed.
    const handleFocusOut = () => {
      if (focusOutTimer) clearTimeout(focusOutTimer);
      focusOutTimer = setTimeout(() => {
        focusOutTimer = null;
        if (!isEditableElement(document.activeElement)) {
          baselineHeight = Math.max(window.innerHeight, viewport.height);
          baselineRef.current = baselineHeight;
          closeNow();
        }
      }, FOCUSOUT_RESET_MS);
    };

    const handleFocusIn = () => {
      if (focusOutTimer) {
        clearTimeout(focusOutTimer);
        focusOutTimer = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && !isEditableElement(document.activeElement)) {
        baselineHeight = Math.max(window.innerHeight, viewport.height);
        baselineRef.current = baselineHeight;
        closeNow();
      }
    };

    // A height learned in portrait is meaningless in landscape and
    // vice versa: drop everything and re-baseline once iOS settles.
    const handleOrientationChange = () => {
      clearTimers();
      pendingValue = 0;
      commit({ type: "orientation_reset" });
      setTimeout(() => {
        baselineHeight = Math.max(window.innerHeight, viewport.height);
        baselineRef.current = baselineHeight;
      }, 200);
    };

    viewport.addEventListener("resize", handleResize);
    viewport.addEventListener("scroll", handleResize);
    window.addEventListener("focusout", handleFocusOut);
    window.addEventListener("focusin", handleFocusIn);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("orientationchange", handleOrientationChange);
    return () => {
      clearTimers();
      viewport.removeEventListener("resize", handleResize);
      viewport.removeEventListener("scroll", handleResize);
      window.removeEventListener("focusout", handleFocusOut);
      window.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("orientationchange", handleOrientationChange);
    };
  }, []);

  // Called from onMouseDown, BEFORE focus fires. Only acts while the
  // keyboard is currently open and the viewport still reflects it.
  const triggerPreLift = () => {
    const current = stateRef.current;
    const viewport = window.visualViewport;
    if (
      current.kind === "open" &&
      current.savedHeight > 0 &&
      (!viewport || baselineRef.current - viewport.height >= 30)
    ) {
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
const FOCUSOUT_RESET_MS = 180;
const INITIAL_KEYBOARD_STATE: KeyboardState = { kind: "idle" };
