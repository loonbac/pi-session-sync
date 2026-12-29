import { useEffect, useState } from "react";

/**
 * Indicador de trabajo del hilo: la grilla de píxeles con wavefront, la
 * etiqueta con brillo y el cronómetro en vivo, adaptados del `LoadingState`
 * que entregó el usuario.
 *
 * Se retiró la variante `Surfer` y su `videoSrc` remoto: un indicador de chat
 * no debe depender de un video alojado por un tercero ni gastar datos móviles.
 * El resto (Drive por defecto, Dots y Orbit) es el código del usuario.
 */

const chevron = Array.from({ length: 9 }, (_, i) => {
  const r = Math.floor(i / 3);
  const c = i % 3;
  return (c + Math.abs(r - 1)) * 90;
});

const ORBIT_ORDER = [0, 1, 2, 5, 8, 7, 6, 3];
const orbit = Array.from({ length: 9 }, (_, i) => {
  const k = ORBIT_ORDER.indexOf(i);
  return k === -1 ? null : k * 110;
});

const PATTERNS = {
  Drive: { delays: chevron, dur: 650, round: false },
  Dots: { delays: chevron, dur: 650, round: true },
  Orbit: { delays: orbit, dur: 950, round: false }
} satisfies Record<string, { delays: (number | null)[]; dur: number; round: boolean }>;

export type WorkVariant = keyof typeof PATTERNS;

export interface WorkIndicatorContext {
  activity: string;
  hasPartialText: boolean;
  hasActiveTodo: boolean;
  hasPendingApproval: boolean;
  isReachable: boolean;
}

/**
 * Etiqueta visible del `WorkIndicator` en el hilo, o "" cuando no debe mostrarse.
 */
export function resolveWorkIndicatorLabel(context: WorkIndicatorContext): string {
  const { activity, hasPartialText, hasActiveTodo, hasPendingApproval, isReachable } = context;
  if (hasPendingApproval) return "";
  if (activity === "starting" || activity === "error" || activity === "blocked") return "";
  if (activity === "tooling" || activity === "editing") return "trabajando";
  if (activity === "thinking") return hasPartialText ? "" : "pensando";
  if (activity === "idle" && hasActiveTodo && isReachable) return "tarea en curso";
  return "";
}

/**
 * Cronómetro en décimas: "12.3s" y, pasado el minuto, "1m 5.4s". Puro y
 * exportado porque es la parte con lógica real y se prueba sola.
 */
export function formatElapsed(tenths: number): string {
  const total = tenths / 10;
  if (total < 60) return `${total.toFixed(1)}s`;
  return `${Math.floor(total / 60)}m ${(total % 60).toFixed(1)}s`;
}

function useElapsed(): string {
  const [tenths, setTenths] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTenths((tenths) => tenths + 1), 100);
    return () => clearInterval(timer);
  }, []);
  return formatElapsed(tenths);
}

export default function WorkIndicator({ label, variant = "Drive" }: { label: string; variant?: WorkVariant }) {
  const elapsed = useElapsed();
  const { delays, dur, round } = PATTERNS[variant] ?? PATTERNS.Drive;

  return (
    <div role="status" className="flex w-fit items-center gap-2.5 py-1">
      <span aria-hidden className="grid shrink-0 grid-cols-[repeat(3,4px)] gap-[1.5px]">
        {delays.map((delay, index) => (
          <span
            key={index}
            className={`size-[4px] bg-ink ${round ? "rounded-full" : "rounded-[1px]"}`}
            style={{
              opacity: delay === null ? 0.07 : 0.15,
              animation: delay === null ? "none" : `pixel-on ${dur}ms ease-in-out ${delay}ms infinite`
            }}
          />
        ))}
      </span>
      <span
        className="bg-clip-text text-[15px] font-medium text-transparent"
        style={{
          backgroundImage: "linear-gradient(90deg, var(--ink-3) 35%, var(--ink) 50%, var(--ink-3) 65%)",
          backgroundSize: "200% 100%",
          animation: "shimmer-text 1.4s linear infinite"
        }}
      >
        {label}
      </span>
      <span className="font-mono text-[14px] text-ink-3 tabular-nums">{elapsed}</span>
    </div>
  );
}
