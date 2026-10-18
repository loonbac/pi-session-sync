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

// Un `attachPinnedScrollObserver` vivió acá y se retiró con motivo medido: un
// ResizeObserver solo dispara cuando cambia la caja del nodo observado, y en
// este hilo ningún nodo del puerto cambia de caja cuando el contenido crece
// (el centinela mide 0 y el contenedor interno lo aplasta el layout flex).
// El fondo se reafirma por frame desde `chat.tsx` mientras la respuesta llega.

