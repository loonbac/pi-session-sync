import type { CSSProperties } from "react";

/**
 * Estilo compartido de los botones de enviar (composer del Inicio y del
 * chat): un solo lugar para el contraste. Habilitado: tinta plena con
 * flecha del fondo (contraste máximo). Deshabilitado: fondo inset con
 * borde y flecha en tinta secundaria — antes era gris sobre gris
 * (`--line-strong` + `--ink-2`, ~2:1 en oscuro) y la flecha casi no se
 * veía.
 */
export function sendButtonStyle(canSend: boolean): CSSProperties {
  return canSend
    ? { background: "var(--ink)", color: "var(--surface)", border: "1px solid transparent" }
    : { background: "var(--inset)", color: "var(--ink-3)", border: "1px solid var(--line-strong)" };
}
