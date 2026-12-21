export type Theme = "light" | "dark";

const STORAGE_KEY = "piTheme";

/** Stored preference, else light (deterministic first paint; the toggle remembers dark). */
export function initialTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Sin almacenamiento se queda en claro.
  }
  return "light";
}

/** Apply the theme to the root class, color-scheme and browser chrome color. */
export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#181818" : "#fcfcfc");
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Sin almacenamiento el tema dura lo que la pestaña.
  }
}

export function otherTheme(theme: Theme): Theme {
  return theme === "dark" ? "light" : "dark";
}
