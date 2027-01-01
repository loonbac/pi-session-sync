"use client";

/**
 * Iconos de archivo/carpeta estilo VS Code para el explorador del workspace:
 * forma de documento/carpeta con sigla de tipo en color semántico (tokens).
 */

export type FileIconTone = "accent" | "green" | "orange" | "red" | "ink3" | "ink2";

const TONE_VAR: Record<FileIconTone, string> = {
  accent: "var(--accent)",
  green: "var(--green)",
  orange: "var(--orange)",
  red: "var(--red)",
  ink3: "var(--ink-3)",
  ink2: "var(--ink-2)"
};

interface FileKind {
  label: string;
  tone: FileIconTone;
}

const BY_EXTENSION: Record<string, FileKind> = {
  ".ts": { label: "TS", tone: "accent" },
  ".tsx": { label: "TS", tone: "accent" },
  ".mts": { label: "TS", tone: "accent" },
  ".cts": { label: "TS", tone: "accent" },
  ".js": { label: "JS", tone: "orange" },
  ".jsx": { label: "JS", tone: "orange" },
  ".mjs": { label: "JS", tone: "orange" },
  ".cjs": { label: "JS", tone: "orange" },
  ".json": { label: "{}", tone: "green" },
  ".md": { label: "MD", tone: "accent" },
  ".mdx": { label: "MD", tone: "accent" },
  ".rs": { label: "RS", tone: "orange" },
  ".py": { label: "PY", tone: "accent" },
  ".go": { label: "GO", tone: "accent" },
  ".css": { label: "#", tone: "accent" },
  ".scss": { label: "#", tone: "accent" },
  ".html": { label: "<>", tone: "red" },
  ".xml": { label: "<>", tone: "orange" },
  ".yml": { label: "YML", tone: "red" },
  ".yaml": { label: "YML", tone: "red" },
  ".toml": { label: "TML", tone: "orange" },
  ".sql": { label: "SQL", tone: "accent" },
  ".sh": { label: ">_", tone: "green" },
  ".bash": { label: ">_", tone: "green" },
  ".zsh": { label: ">_", tone: "green" },
  ".png": { label: "IMG", tone: "accent" },
  ".jpg": { label: "IMG", tone: "accent" },
  ".jpeg": { label: "IMG", tone: "accent" },
  ".gif": { label: "IMG", tone: "accent" },
  ".webp": { label: "IMG", tone: "accent" },
  ".svg": { label: "SVG", tone: "orange" },
  ".ico": { label: "IMG", tone: "ink3" },
  ".pdf": { label: "PDF", tone: "red" },
  ".zip": { label: "ZIP", tone: "orange" },
  ".tar": { label: "ZIP", tone: "orange" },
  ".gz": { label: "ZIP", tone: "orange" },
  "..lock": { label: "LK", tone: "ink3" },
  ".env": { label: "ENV", tone: "orange" },
  ".gitignore": { label: "GIT", tone: "red" },
  ".gitattributes": { label: "GIT", tone: "red" },
  ".dockerignore": { label: "GIT", tone: "accent" },
  ".editorconfig": { label: "CFG", tone: "ink3" },
  ".txt": { label: "TXT", tone: "ink3" },
  ".log": { label: "LOG", tone: "ink3" },
  ".csv": { label: "CSV", tone: "green" },
  ".woff": { label: "FNT", tone: "ink3" },
  ".woff2": { label: "FNT", tone: "ink3" },
  ".ttf": { label: "FNT", tone: "ink3" },
  ".wasm": { label: "BIN", tone: "ink3" },
  ".exe": { label: "BIN", tone: "ink3" },
  ".so": { label: "BIN", tone: "ink3" },
  ".dylib": { label: "BIN", tone: "ink3" },
  ".a": { label: "BIN", tone: "ink3" },
  ".o": { label: "BIN", tone: "ink3" }
};

const BY_NAME: Record<string, FileKind> = {
  Dockerfile: { label: "DOK", tone: "accent" },
  Makefile: { label: "MK", tone: "orange" },
  "package.json": { label: "{}", tone: "green" },
  "package-lock.json": { label: "{}", tone: "green" },
  "tsconfig.json": { label: "TS", tone: "accent" },
  "eslint.config.mjs": { label: "ESL", tone: "accent" },
  "eslint.config.js": { label: "ESL", tone: "accent" },
  "vite.config.ts": { label: "VIT", tone: "accent" },
  "tailwind.config.ts": { label: "TW", tone: "accent" }
};

export function workspaceFileKind(path: string): FileKind {
  const base = path.split("/").pop() ?? path;
  const byName = BY_NAME[base];
  if (byName) return byName;
  const dot = base.lastIndexOf(".");
  if (dot > 0) {
    const byExt = BY_EXTENSION[base.slice(dot).toLowerCase()];
    if (byExt) return byExt;
  }
  if (base.startsWith(".")) return { label: "CFG", tone: "ink3" };
  return { label: "FIL", tone: "ink3" };
}

export default function FileTypeIcon({
  path,
  kind = "file",
  tone = "ink3"
}: {
  path: string;
  kind?: "file" | "folder";
  open?: boolean;
  tone?: FileIconTone;
}) {
  if (kind === "folder") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0" style={{ color: TONE_VAR[tone] }}>
        <path
          d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"
          fill="currentColor"
          fillOpacity="0.28"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  const fileKind = workspaceFileKind(path);
  const color = TONE_VAR[fileKind.tone];
  const stroke = { fill: "none", stroke: color, strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const glyph = (() => {
    switch (fileKind.label) {
      case "TS":
      case "JS":
        return (
          <text x="12" y="15.8" textAnchor="middle" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fontSize="6" fontWeight="800" fill={color}>
            {fileKind.label}
          </text>
        );
      case "{}":
        return <path d="M8 4c-1.5 0-2 1-2 3v3c0 1-.5 1.5-1.5 2C5.5 13 6 13.5 6 14.5v3c0 2 .5 3 2 3M16 4c1.5 0 2 1 2 3v3c0 1 .5 1.5 1.5 2-.5 0-1.5.5-1.5 2.5v3c0 2-.5 3-2 3" {...stroke} />;
      case "MD":
        return (
          <g {...stroke}>
            <path d="M6 6h12M6 10h8M6 14h10M6 18h6" />
          </g>
        );
      case "#":
        return (
          <g {...stroke}>
            <path d="M9 4 7.5 20M16.5 4 15 20M4.5 9h16M3.5 15h16" />
          </g>
        );
      case "<>":
        return <path d="M8 7 3.5 12 8 17M16 7l4.5 5L16 17" {...stroke} />;
      case ">_":
        return (
          <g {...stroke}>
            <path d="M5 8l4 4-4 4M12 17h7" />
          </g>
        );
      case "GIT":
        return (
          <g {...stroke}>
            <circle cx="6" cy="6" r="2.2" fill={color} stroke="none" />
            <circle cx="6" cy="18" r="2.2" fill={color} stroke="none" />
            <circle cx="17" cy="8" r="2.2" fill={color} stroke="none" />
            <path d="M6 8.2v7.6M17 10.2c0 4-6 3.4-9 5.4" />
          </g>
        );
      case "IMG":
      case "SVG":
        return (
          <g {...stroke}>
            <rect x="4" y="5" width="16" height="14" rx="1.5" />
            <circle cx="9" cy="10" r="1.6" fill={color} stroke="none" />
            <path d="m4 16 5-4 3.5 3L17 11l3 3" />
          </g>
        );
      case "PDF":
        return (
          <g {...stroke}>
            <path d="M6 7h9M6 11h12M6 15h7" />
            <path d="M15 3v18" strokeOpacity="0.6" />
          </g>
        );
      case "ZIP":
        return (
          <g {...stroke}>
            <rect x="5" y="4" width="14" height="16" rx="1.5" />
            <path d="M12 4v5M12 12v2M12 17v2" strokeWidth="2.4" />
          </g>
        );
      case "SQL":
        return (
          <g {...stroke}>
            <ellipse cx="12" cy="6" rx="7" ry="2.6" />
            <path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" />
          </g>
        );
      case "CFG":
      case "TML":
      case "YML":
        return (
          <g {...stroke}>
            <circle cx="12" cy="12" r="3.2" />
            <path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M18 6l-2.1 2.1M8.1 15.9 6 18" />
          </g>
        );
      case "FNT":
        return (
          <text x="12" y="16.5" textAnchor="middle" fontFamily="Georgia, serif" fontSize="10" fontWeight="700" fill={color}>
            A
          </text>
        );
      case "BIN":
        return (
          <g fill={color}>
            <rect x="5" y="5" width="4" height="4" rx="1" />
            <rect x="15" y="5" width="4" height="4" rx="1" />
            <rect x="10" y="10" width="4" height="4" rx="1" />
            <rect x="5" y="15" width="4" height="4" rx="1" />
            <rect x="15" y="15" width="4" height="4" rx="1" />
          </g>
        );
      default:
        return (
          <text x="12" y="15.8" textAnchor="middle" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fontSize={fileKind.label.length >= 3 ? 5.2 : 6.4} fontWeight="700" fill={color}>
            {fileKind.label}
          </text>
        );
    }
  })();
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"
        fill="none"
        stroke={color}
        strokeOpacity="0.5"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M14 2v6h6" fill="none" stroke={color} strokeOpacity="0.5" strokeWidth="1.5" strokeLinejoin="round" />
      {glyph}
    </svg>
  );
}
