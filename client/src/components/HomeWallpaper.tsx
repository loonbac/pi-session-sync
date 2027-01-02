/**
 * Fondo ambiental semitranslúcido del Inicio, inspirado en la referencia
 * («Into the Unknown»): cielo estrellado, cristales y cintas fluidas en el
 * tono acento que asoman por la derecha y se desvanecen hacia el centro
 * para no pelear con el composer ni con el panel de uso. Es SVG dibujado,
 * sin imagen externa; va detrás del contenido (`pointer-events-none`) y
 * respeta ambos temas porque usa variables del sistema de diseño.
 */

const STARS: Array<{ x: number; y: number; s: number; o: number }> = [
  { x: 60, y: 80, s: 9, o: 0.5 },
  { x: 210, y: 40, s: 6, o: 0.35 },
  { x: 340, y: 110, s: 5, o: 0.3 },
  { x: 130, y: 230, s: 7, o: 0.4 },
  { x: 420, y: 60, s: 8, o: 0.45 },
  { x: 560, y: 150, s: 5, o: 0.3 },
  { x: 90, y: 380, s: 6, o: 0.3 },
  { x: 680, y: 90, s: 9, o: 0.5 },
  { x: 760, y: 220, s: 6, o: 0.4 },
  { x: 620, y: 320, s: 5, o: 0.3 }
];

const DOTS: Array<{ x: number; y: number; r: number; o: number }> = [
  { x: 150, y: 150, r: 2, o: 0.5 },
  { x: 280, y: 200, r: 1.5, o: 0.4 },
  { x: 480, y: 120, r: 2, o: 0.45 },
  { x: 540, y: 260, r: 1.5, o: 0.35 },
  { x: 200, y: 320, r: 2, o: 0.4 },
  { x: 720, y: 160, r: 2.5, o: 0.5 },
  { x: 800, y: 300, r: 1.5, o: 0.4 },
  { x: 60, y: 300, r: 1.5, o: 0.35 },
  { x: 380, y: 280, r: 1.5, o: 0.3 },
  { x: 660, y: 420, r: 2, o: 0.35 }
];

/** Estrella de cuatro puntas centrada en el origen, radio `s`. */
function starPath(s: number): string {
  const inner = s * 0.22;
  return [
    `M0 ${-s} L${inner} ${-inner} L${s} 0 L${inner} ${inner} L0 ${s} L${-inner} ${inner} L${-s} 0 L${-inner} ${-inner} Z`
  ].join(" ");
}

export default function HomeWallpaper() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{
        maskImage:
          "radial-gradient(ellipse 105% 85% at 62% 18%, black 34%, transparent 78%)",
        WebkitMaskImage:
          "radial-gradient(ellipse 105% 85% at 62% 18%, black 34%, transparent 78%)"
      }}
    >
      <svg
        viewBox="0 0 880 520"
        preserveAspectRatio="xMaxYMin slice"
        className="absolute inset-0 h-full w-full"
        focusable="false"
      >
        {/* Cintas fluidas azules que entran desde la derecha, como el pelo/agua de la referencia. */}
        <g fill="none" strokeLinecap="round">
          <path d="M880 90 C 720 60, 640 170, 760 240 C 850 292, 800 380, 700 360" stroke="var(--accent)" strokeWidth="26" opacity="0.10" />
          <path d="M880 150 C 740 120, 680 210, 790 280 C 870 330, 830 420, 760 430" stroke="var(--accent)" strokeWidth="16" opacity="0.14" />
          <path d="M880 210 C 770 190, 730 260, 820 320 C 880 360, 860 440, 820 470" stroke="var(--accent-ink)" strokeWidth="10" opacity="0.16" />
          <path d="M880 60 C 760 30, 700 110, 800 170" stroke="var(--accent)" strokeWidth="8" opacity="0.12" />
          <path d="M-40 470 C 160 430, 300 470, 460 440 C 560 422, 640 450, 720 480" stroke="var(--accent)" strokeWidth="12" opacity="0.07" />
        </g>

        {/* Cristales romboidales con facetas, arriba a la derecha. */}
        <g stroke="var(--accent)" strokeWidth="1.2" fill="var(--accent)" fillOpacity="0.07">
          <g transform="translate(790 70) rotate(18)">
            <polygon points="0,-46 20,0 0,46 -20,0" />
            <path d="M0 -46 L0 46 M-20 0 L20 0" fill="none" opacity="0.55" />
          </g>
          <g transform="translate(700 150) rotate(-12) scale(0.55)">
            <polygon points="0,-46 20,0 0,46 -20,0" />
            <path d="M0 -46 L0 46 M-20 0 L20 0" fill="none" opacity="0.55" />
          </g>
          <g transform="translate(140 120) rotate(24) scale(0.4)">
            <polygon points="0,-46 20,0 0,46 -20,0" />
            <path d="M0 -46 L0 46 M-20 0 L20 0" fill="none" opacity="0.5" />
          </g>
        </g>

        {/* Estrellas y polvo estelar. */}
        {STARS.map((star, index) => (
          <path
            key={index}
            d={starPath(star.s)}
            transform={`translate(${star.x} ${star.y})`}
            fill="var(--accent-ink)"
            opacity={star.o}
          />
        ))}
        {DOTS.map((dot, index) => (
          <circle key={index} cx={dot.x} cy={dot.y} r={dot.r} fill="var(--accent)" opacity={dot.o} />
        ))}
      </svg>
    </div>
  );
}
