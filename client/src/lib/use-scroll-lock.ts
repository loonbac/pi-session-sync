import { useEffect } from "react";

// Adapted from ios-pwa-keyboard-fix (MIT © 2026 Cristian Bucioaca,
// https://github.com/Crscristi28/ios-pwa-keyboard-fix): conditional
// scroll-lock safety net. While the keyboard is open, Safari can still
// scroll the document when the keyboard mode switches (text ↔ emoji),
// which has no onMouseDown moment to pre-lift on. This snaps scrollY back
// to 0 so the composer does not drift with the page. Inactive otherwise,
// so legitimate scroll is never fought.
export function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const preventScroll = () => {
      if (window.scrollY > 0) {
        window.scrollTo(0, 0);
      }
    };
    window.addEventListener("scroll", preventScroll);
    return () => {
      window.removeEventListener("scroll", preventScroll);
    };
  }, [active]);
}
