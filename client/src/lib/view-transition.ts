export interface ViewTransitionOrigin {
  x: number;
  y: number;
}

/**
 * Runs a DOM/state update inside a View Transition when the browser supports
 * it, so view and session switches cross-fade instead of cutting. Falls back
 * to the plain update when the API is unavailable or the user prefers
 * reduced motion — state never depends on the animation running.
 *
 * When `origin` is given (e.g. the theme toggle button), the root carries
 * the `vt-origin` class plus `--vt-x`/`--vt-y` custom properties for the
 * duration of the transition so CSS can reveal the new view as a circle
 * expanding from that point. Other callers keep the plain cross-fade.
 */
export function withViewTransition(update: () => void, origin?: ViewTransitionOrigin): void {
  if (typeof document === "undefined") {
    update();
    return;
  }
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => { finished?: Promise<unknown> } | undefined;
  };
  if (typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    (window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      // Narrow (phone) layouts skip the snapshot/transition entirely:
      // capturing a heavy chat DOM in startViewTransition can OOM-kill
      // WebKit's WebContent process, which restarts the installed PWA.
      window.matchMedia("(max-width: 47.99rem)").matches)
  ) {
    update();
    return;
  }

  const root = document.documentElement;
  const cleanupOrigin = (): void => {
    root.classList.remove("vt-origin");
    root.style.removeProperty("--vt-x");
    root.style.removeProperty("--vt-y");
  };

  if (origin) {
    root.classList.add("vt-origin");
    root.style.setProperty("--vt-x", `${origin.x}px`);
    root.style.setProperty("--vt-y", `${origin.y}px`);
  }

  try {
    const transition = doc.startViewTransition(update);
    if (origin) {
      transition?.finished?.then(cleanupOrigin, cleanupOrigin);
    }
  } catch {
    cleanupOrigin();
    update();
  }
}
