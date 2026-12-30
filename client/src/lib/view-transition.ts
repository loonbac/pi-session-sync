/**
 * Runs a DOM/state update inside a View Transition when the browser supports
 * it, so view and session switches cross-fade instead of cutting. Falls back
 * to the plain update when the API is unavailable or the user prefers
 * reduced motion — state never depends on the animation running.
 */
export function withViewTransition(update: () => void): void {
  if (typeof document === "undefined") {
    update();
    return;
  }
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => unknown;
  };
  if (typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    update();
    return;
  }
  try {
    doc.startViewTransition(update);
  } catch {
    update();
  }
}
