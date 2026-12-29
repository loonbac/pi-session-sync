import { useEffect, useRef, useState } from "react";
import { shouldReduceMotion, textToTokens, WORD_MS } from "./streaming";

/**
 * La pieza StreamingText del usuario, adaptada al hilo real.
 *
 * Se conserva: palabras que se revelan a 55ms, caret mientras transmite,
 * fila de acciones al completar. Se retira con motivo documentado:
 * citas/fuentes y follow-ups (el hilo no trae esos datos — mostrarlos
 * vacíos sería mentir), y de las 4 acciones solo copiar (portapapeles)
 * y reintentar (recarga el hilo) tienen efecto real. Sin dependencias.
 */

/** Re-exportados para el cableado del chat. */
export { textToTokens, WORD_MS };

const COPY_ICON = (
  <g>
    <rect x="9" y="9" width="12" height="12" rx="2.5" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </g>
);

const RETRY_ICON = <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />;

/** copiar + reintentar: las únicas acciones con efecto real en el hilo. */
export function MessageActions({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // Sin portapapeles se sigue igual; el botón no promete de más.
    }
  };
  const actions = [
    { label: copied ? "Copiado" : "Copiar", icon: COPY_ICON, run: () => void copy() },
    { label: "Reintentar", icon: RETRY_ICON, run: () => onRetry?.() }
  ];
  return (
    <div className="mt-1.5 flex items-center gap-0.5">
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          aria-label={action.label}
          title={action.label}
          onClick={action.run}
          className="btn-spring flex size-6 items-center justify-center rounded-chip text-ink-3 hover:bg-hover hover:text-ink-2 active:bg-inset"
        >
          <svg
            key={action.label}
            className={action.label === "Copiado" ? "anim-icon-pop" : undefined}
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {action.icon}
          </svg>
        </button>
      ))}
    </div>
  );
}

/**
 * Revelado palabra por palabra del texto vivo. `tokens` crece con cada
 * poll y el conteo lo sigue sin reiniciar; si el contenido cambia de raíz
 * (turno nuevo con el mismo id), el conteo arranca de cero. Al completar,
 * aparecen las acciones. Con movimiento reducido, todo de golpe.
 */
export default function StreamingText({
  tokens,
  fullText,
  onRetry
}: {
  tokens: string[];
  fullText: string;
  onRetry?: () => void;
}) {
  const reduceMotion = shouldReduceMotion();
  const [count, setCount] = useState(() => (reduceMotion ? tokens.length : 0));
  const key = tokens.join(" ");
  const keyRef = useRef(key);

  useEffect(() => {
    const previous = keyRef.current;
    keyRef.current = key;
    if (previous === key) return;
    // Turno nuevo con el mismo id: arranca de cero, salvo que el texto
    // solo creció (el parcial avanzó) — ahí el conteo lo sigue sin saltos.
    if (reduceMotion || !key.startsWith(previous)) {
      setCount(reduceMotion ? tokens.length : 0);
    }
  }, [key, reduceMotion, tokens.length]);
  const done = reduceMotion || count >= tokens.length;

  useEffect(() => {
    if (done) return;
    const timer = setTimeout(() => setCount((c) => Math.min(c + 1, tokens.length)), WORD_MS);
    return () => clearTimeout(timer);
  }, [count, done, tokens.length]);

  return (
    <div className="min-w-0 w-full max-w-full [overflow-wrap:anywhere]">
      <p className="text-[17px] leading-relaxed text-ink">
        {tokens.slice(0, count).map((token, i) => (
          <span key={i} className={reduceMotion ? "inline" : "inline blur-resolve"}>
            {token}{" "}
          </span>
        ))}
        {!done && <span className="stream-caret is-streaming" aria-hidden="true" />}
      </p>
      {done && <MessageActions text={fullText} onRetry={onRetry} />}
    </div>
  );
}
