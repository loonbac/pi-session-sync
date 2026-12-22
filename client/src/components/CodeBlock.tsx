"use client";

import { useState } from "react";
import type { DiffRow, ToolCodeBlock } from "../lib/code-diff";

export type CodeBlockLabels = {
  copy?: string;
  copied?: string;
};

export type CodeBlockProps = ToolCodeBlock & {
  labels?: CodeBlockLabels;
  className?: string;
};

const KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "return",
  "static",
  "switch",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
]);

const TOKEN_RE =
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b(?=\s*\()|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

const HATCHED_RED_BAR =
  "repeating-linear-gradient(45deg, var(--red) 0, var(--red) 1.5px, transparent 1.5px, transparent 3px)";

function renderSyntaxLine(line: string): React.ReactNode {
  if (line.length === 0) return "\u00A0";

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;

  for (let match = TOKEN_RE.exec(line); match !== null; match = TOKEN_RE.exec(line)) {
    const start = match.index;
    const token = match[0];

    if (start > lastIndex) {
      nodes.push(line.slice(lastIndex, start));
    }

    const firstChar = token[0];
    if (firstChar === "\"" || firstChar === "'" || firstChar === "`" || (firstChar >= "0" && firstChar <= "9")) {
      nodes.push(
        <span key={start} style={{ color: "var(--green)" }}>
          {token}
        </span>,
      );
    } else if (KEYWORDS.has(token)) {
      nodes.push(
        <span key={start} style={{ color: "var(--orange)" }}>
          {token}
        </span>,
      );
    } else if (line.slice(start + token.length).trimStart().startsWith("(")) {
      nodes.push(
        <span key={start} style={{ color: "var(--accent-ink)" }}>
          {token}
        </span>,
      );
    } else {
      nodes.push(token);
    }

    lastIndex = start + token.length;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }

  return nodes;
}

function countDiffStats(diff: DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of diff) {
    if (row.type === "add") added++;
    else if (row.type === "del") removed++;
  }
  return { added, removed };
}

export default function CodeBlock(props: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const copyLabel = props.labels?.copy ?? "Copiar";
  const copiedLabel = props.labels?.copied ?? "Copiado";

  const handleCopy = async () => {
    if (props.variant !== "Code") return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(props.code);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    } catch {
      // Clipboard writes can fail on insecure contexts or denied permissions.
    }
  };

  const stats = props.variant === "Diff" ? countDiffStats(props.diff) : null;

  return (
    <div
      className={`w-full max-w-full overflow-hidden rounded-card bg-surface shadow-card${props.className ? ` ${props.className}` : ""}`}
    >
      <div className="flex h-11 items-center justify-between gap-2 border-b border-line px-4 text-[12.5px]">
        <div className="flex min-w-0 items-center gap-2 text-ink">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0 text-ink-3"
            aria-hidden="true"
          >
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <path d="M14 2v6h6" />
          </svg>
          <span className="min-w-0 truncate font-mono text-ink">{props.filename}</span>
        </div>

        {props.variant === "Diff" && stats ? (
          <div className="flex shrink-0 items-center gap-2 font-mono text-[12px] tabular-nums">
            <span className="text-green">+{stats.added}</span>
            <span className="text-red">-{stats.removed}</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              void handleCopy();
            }}
            className={`btn-spring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2 text-[12px] font-medium hover:bg-hover ${copied ? "text-green" : "text-ink-2 hover:text-ink"}`}
          >
            <span key={copied ? "copied" : "copy"} className={copied ? "anim-icon-pop" : undefined}>
              {copied ? copiedLabel : copyLabel}
            </span>
          </button>
        )}
      </div>

      <div className="py-3 font-mono text-[12.5px] leading-[1.65] text-ink-2">
        {props.variant === "Code" ? (
          <div className="flex flex-col">
            {props.lines.map((line, index) => (
              <div key={index} className="flex min-w-0 items-start pr-3">
                <span className="w-[2.5rem] shrink-0 select-none border-r border-line pr-2.5 text-right tabular-nums text-ink-3">
                  {index + 1}
                </span>
                <code className="min-w-0 flex-1 pl-3 break-words whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {renderSyntaxLine(line)}
                </code>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col">
            {props.diff.map((row, index) => {
              const lineNo = row.type === "del" ? row.old : row.cur;
              const rowBg =
                row.type === "add" ? "bg-green-tint" : row.type === "del" ? "bg-red-tint" : "";
              const barStyle: React.CSSProperties =
                row.type === "add"
                  ? { background: "var(--green)" }
                  : row.type === "del"
                    ? { backgroundImage: HATCHED_RED_BAR }
                    : {};

              return (
                <div key={index} className={`relative flex min-w-0 items-start pr-3 ${rowBg}`}>
                  <span
                    aria-hidden="true"
                    className="w-[3px] shrink-0 self-stretch"
                    style={barStyle}
                  />
                  <span className="w-[2.5rem] shrink-0 select-none pr-2.5 text-right tabular-nums text-ink-3">
                    {lineNo ?? ""}
                  </span>
                  <code className="min-w-0 flex-1 pl-1 break-words whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {row.pieces.length === 0 || (row.pieces.length === 1 && row.pieces[0].text.length === 0)
                      ? "\u00A0"
                      : row.pieces.map((piece, pIndex) =>
                          piece.change ? (
                            <span
                              key={pIndex}
                              className="rounded-[2px]"
                              style={{
                                backgroundColor:
                                  piece.change === "add"
                                    ? "color-mix(in srgb, var(--green) 18%, transparent)"
                                    : "color-mix(in srgb, var(--red) 18%, transparent)",
                              }}
                            >
                              {piece.text}
                            </span>
                          ) : (
                            <span key={pIndex}>{piece.text}</span>
                          ),
                        )}
                  </code>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
