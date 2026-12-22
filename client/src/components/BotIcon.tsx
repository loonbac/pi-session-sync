"use client";

/* Original minimal bot-head icon for open Pi sessions.
 * Uses semantic theme variables (--ink / --canvas) so it adapts to light and
 * dark mode automatically, with subtle CSS motion that collapses under
 * prefers-reduced-motion. */

export type BotIconState = "idle" | "working" | "attention" | "error";

export default function BotIcon({
  state = "idle",
  color,
  size = 26,
  className = "",
}: {
  state?: BotIconState;
  color?: string;
  size?: number;
  className?: string;
}) {
  const headFill =
    color ??
    (state === "attention"
      ? "var(--accent)"
      : state === "error"
      ? "var(--red)"
      : "var(--ink)");
  const eyeFill = color ? "#ffffff" : "var(--canvas)";

  const eyeAnimation =
    state === "working"
      ? "bot-scan 2s ease-in-out infinite"
      : state === "idle"
      ? "bot-blink 4.8s ease-in-out infinite"
      : undefined;

  const headAnimation =
    state === "attention" ? "bot-bob 1.4s ease-in-out infinite" : undefined;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 transition-transform duration-150 ${className}`}
      style={headAnimation ? { animation: headAnimation } : undefined}
    >
      {/* Rounded bot head silhouette */}
      <path
        d="M12 3.2c5.4 0 8.8 2.85 8.8 8.35 0 5.5-3.4 9.25-8.8 9.25s-8.8-3.75-8.8-9.25C3.2 6.05 6.6 3.2 12 3.2Z"
        fill={headFill}
      />
      {/* Expressive eyes adapted to the session state */}
      <g
        style={{
          transformOrigin: "12px 11.8px",
          ...(eyeAnimation ? { animation: eyeAnimation } : {}),
        }}
      >
        {state === "error" ? (
          <>
            <path
              d="M7.6 10.6l2.8 1.5"
              stroke={eyeFill}
              strokeWidth="2.1"
              strokeLinecap="round"
            />
            <path
              d="M16.4 10.6l-2.8 1.5"
              stroke={eyeFill}
              strokeWidth="2.1"
              strokeLinecap="round"
            />
          </>
        ) : state === "attention" ? (
          <>
            <ellipse cx="8.9" cy="11.2" rx="1.6" ry="2.6" fill={eyeFill} />
            <ellipse cx="15.1" cy="11.2" rx="1.6" ry="2.6" fill={eyeFill} />
          </>
        ) : (
          <>
            <rect x="7.5" y="9.4" width="2.8" height="4.4" rx="1.4" fill={eyeFill} />
            <rect x="13.7" y="9.4" width="2.8" height="4.4" rx="1.4" fill={eyeFill} />
          </>
        )}
      </g>
    </svg>
  );
}
