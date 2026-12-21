// Adjuntos de imagen (T6 de odd/tasks/pi-control-surface.md): qué imágenes
// se aceptan y cuánto se achican antes de viajar. El cuerpo HTTP del daemon
// acepta hasta 1 MiB, así que el base64 que sale de acá se mantiene por
// debajo con margen para el JSON que lo envuelve.

export const MAX_IMAGE_BASE64_CHARS = 850_000;

const ALLOWED_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif"
]);

export function isImageMimeAllowed(mediaType: string): boolean {
  return ALLOWED_MEDIA_TYPES.has(mediaType);
}

/**
 * Tamaño destino tras achicar: el lado mayor topa en `maxDimension` (1568),
 * sin agrandar nunca y sin deformar la proporción.
 */
export function planImageResize(
  width: number,
  height: number,
  maxDimension = 1568
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}
