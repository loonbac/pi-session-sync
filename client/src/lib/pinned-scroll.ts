export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Returns true if the scroll container is at (or within `threshold` px of)
 * the bottom, or if the content is shorter than the viewport (nothing to scroll).
 */
export function isPinnedToBottom(
  metrics: ScrollMetrics,
  threshold = 32
): boolean {
  if (metrics.scrollHeight <= metrics.clientHeight) {
    return true;
  }
  const distanceFromBottom = metrics.scrollHeight - (metrics.scrollTop + metrics.clientHeight);
  return distanceFromBottom <= threshold;
}

/**
 * Attaches a ResizeObserver to a sentinel node at the bottom of a scroll container.
 * While `isPinned()` returns true, any resize sets container.scrollTop = container.scrollHeight
 * immediately without animation (smooth scrolling would fight rapid streaming text reveals).
 * Returns a cleanup function that disconnects the observer.
 */
export function attachPinnedScrollObserver(
  container: HTMLElement,
  sentinel: HTMLElement,
  isPinned: () => boolean
): () => void {
  if (typeof ResizeObserver === "undefined") {
    return () => {};
  }
  const observer = new ResizeObserver(() => {
    if (isPinned()) {
      container.scrollTop = container.scrollHeight;
    }
  });
  observer.observe(sentinel);
  return () => {
    observer.disconnect();
  };
}
