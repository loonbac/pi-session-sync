import { useEffect, useState, type MouseEvent } from "react";
import { applyTheme, initialTheme, otherTheme, type Theme } from "../lib/theme";
import { withViewTransition } from "../lib/view-transition";

/** Roam-style icon control: toggles light/dark and remembers the choice. */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const next = initialTheme();
    setTheme(next);
    applyTheme(next);
  }, []);

  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    const next = otherTheme(theme);
    const rect = event.currentTarget.getBoundingClientRect();
    withViewTransition(
      () => {
        setTheme(next);
        applyTheme(next);
      },
      { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    );
  };

  const dark = theme === "dark";
  return (
    <button
      type="button"
      className="roam-icon-btn"
      aria-label={dark ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
      title={dark ? "Modo claro" : "Modo oscuro"}
      onClick={toggle}
    >
      {dark ? (
        <svg key="sun" className="anim-icon-pop" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
      ) : (
        <svg key="moon" className="anim-icon-pop" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
        </svg>
      )}
    </button>
  );
}
