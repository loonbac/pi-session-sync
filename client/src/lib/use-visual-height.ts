import { useEffect, useState } from "react";

/**
 * The visible height in px, measured from the visual viewport. iOS dvh lies
 * in edge cases (toolbar, keyboard, standalone quirks): the root sized with
 * dvh ends up shorter than the screen and leaves a dead gap below the
 * composer. Ground truth beats units. Null until the first measure, so the
 * first paint still uses dvh from the class.
 */
export function useVisualHeight(): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setHeight(Math.round(viewport.height));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);
  return height;
}
