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
  const fontSize = fileKind.label.length >= 3 ? 5.2 : 6.4;
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"
        fill="none"
        stroke={color}
        strokeOpacity="0.55"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M14 2v6h6" fill="none" stroke={color} strokeOpacity="0.55" strokeWidth="1.6" strokeLinejoin="round" />
      <text
        x="12"
        y="15.5"
        textAnchor="middle"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontSize={fontSize}
        fontWeight="700"
        fill={color}
      >
        {fileKind.label}
      </text>
    </svg>
  );
}
