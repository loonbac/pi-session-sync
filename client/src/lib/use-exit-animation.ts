"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Salida animada para paneles que se desmontan de golpe: `requestClose`
 * activa la animación de salida (`closing`) durante `durationMs` y solo
 * entonces llama a `onClose`. Con `prefers-reduced-motion` cierra al instante.
 * Es CSS transform/opacity (barato, seguro en móvil), no View Transition.
 */
export function useExitAnimation(onClose: () => void, durationMs = 180) {
  const [closing, setClosing] = useState(false);
  const timerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const requestClose = useCallback(() => {
    if (closing) return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || durationMs <= 0) {
      onCloseRef.current();
      return;
    }
    setClosing(true);
    timerRef.current = window.setTimeout(() => onCloseRef.current(), durationMs);
  }, [closing, durationMs]);

  return { closing, requestClose };
}
