import { useEffect, useRef, useState } from "react";

// Adapted from ios-pwa-keyboard-fix (MIT © 2026 Cristian Bucioaca,
// https://github.com/Crscristi28/ios-pwa-keyboard-fix): pre-lift on
// mousedown plus an 80ms stability filter instead of a per-device
// whitelist. Wired to our in-flow composer (the lift is consumed as a
// translateY, not a fixed bar).

// Only commits a height when iOS reports the same value for STABILITY_MS:
// transient mid-transition readings (text ↔ emoji, mid-frame artifacts)
// never land, only the value iOS finally settles on.
const STABILITY_MS = 80;

export function useKeyboardHeight() {
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);

  // Mirrors in refs so triggerPreLift sees fresh values from an onMouseDown
  // handler without re-creating the function each render.
  const savedHeight = useRef(0);
  const hasOpenedOnce = useRef(false);
  const isVisibleRef = useRef(false);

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
        setKeyboardHeight(0);
        setIsKeyboardVisible(false);
        isVisibleRef.current = false;
        return;
      }

      // Each new resize within STABILITY_MS restarts the timer.
      pendingValue = calculatedHeight;
      if (stabilityTimer) clearTimeout(stabilityTimer);
      stabilityTimer = setTimeout(() => {
        savedHeight.current = pendingValue;
        hasOpenedOnce.current = true;
        isVisibleRef.current = true;
        setKeyboardHeight(pendingValue);
        setIsKeyboardVisible(true);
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
      savedHeight.current = 0;
      hasOpenedOnce.current = false;
      isVisibleRef.current = false;
      setKeyboardHeight(0);
      setIsKeyboardVisible(false);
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
    if (hasOpenedOnce.current && savedHeight.current > 0 && isVisibleRef.current) {
      setKeyboardHeight(savedHeight.current);
    }
  };

  return { keyboardHeight, isKeyboardVisible, triggerPreLift };
}
