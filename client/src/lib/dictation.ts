// Dictado real (T2 de odd/tasks/pi-control-surface.md): piezas puras del
// reconocimiento de voz del navegador. La interfaz es estructural a
// propósito: el lib DOM no declara SpeechRecognition en todos los setups y
// el estándar convive con el prefijo `webkit` en Safari/Chrome.

export interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionResultEventLike {
  readonly results: readonly SpeechRecognitionResultLike[];
}

export interface DictationRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export type DictationRecognitionCtor = new () => DictationRecognition;

interface RecognitionWindowLike {
  readonly SpeechRecognition?: unknown;
  readonly webkitSpeechRecognition?: unknown;
}

/**
 * El constructor de reconocimiento disponible, o null si el navegador no
 * tiene dictado. Sin constructor no hay botón: un control muerto en la
 * pantalla sería mentir sobre una capacidad que no está.
 */
export function pickSpeechRecognition(win: object): DictationRecognitionCtor | null {
  const like = win as RecognitionWindowLike;
  if (typeof like.SpeechRecognition === "function") {
    return like.SpeechRecognition as DictationRecognitionCtor;
  }
  if (typeof like.webkitSpeechRecognition === "function") {
    return like.webkitSpeechRecognition as DictationRecognitionCtor;
  }
  return null;
}

/** El texto de los resultados finales, en orden; los provisorios no entran. */
export function finalTranscript(results: readonly SpeechRecognitionResultLike[]): string {
  const parts: string[] = [];
  for (const result of results) {
    if (!result.isFinal || result.length === 0) continue;
    const text = result[0]?.transcript.trim() ?? "";
    if (text.length > 0) parts.push(text);
  }
  return parts.join(" ");
}

/**
 * Anexa una transcripción final al borrador con exactamente un espacio de
 * separación (ninguno tras un salto de línea, ninguno duplicado).
 */
export function appendTranscript(draft: string, text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return draft;
  if (draft.length === 0) return trimmed;
  if (/\s$/.test(draft)) return draft + trimmed;
  return `${draft} ${trimmed}`;
}
