"use client";

import { useState } from "react";
import CodeBlock from "./CodeBlock";
import type { ToolCodeBlock } from "../lib/code-diff";

/* Compact agent run: tool calls as rows with inline chips that expand to
 * show what the tool actually did. Adapted from the ToolChips design to our
 * real transcript tools (bash, read, edit/write, web) and light/dark tokens. */

const Icons: Record<string, React.ReactNode> = {
  think: <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />,
  write: <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" /></g>,
  run: <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 17l6-5-6-5M12 19h8" /></g>,
  read: <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></g>,
};

export type ToolDetailLine = { text: string; tone?: "add" | "del" };
export type ToolStep = {
  icon: string;
  label: string;
  chip: string;
  mono: boolean;
  detailMono: boolean;
  detail: ToolDetailLine[];
  images?: Array<{ mediaType: string; data: string }>;
  codeBlock?: ToolCodeBlock;
};

export default function ToolChips({
  steps,
  header,
  className,
  active = false,
  onPreviewImage,
}: {
  steps: ToolStep[];
  header?: string;
  className?: string;
  /** When true, expands to show live actions; compacts automatically once finished unless toggled manually. */
  active?: boolean;
  onPreviewImage?: (image: { mediaType: string; data: string }) => void;
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen ?? Boolean(active);
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  if (steps.length === 0) return null;
  const toggleRow = (key: string) =>
    setOpenRows((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className={`w-full max-w-full${className ? ` ${className}` : ""}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setManualOpen((current) => !(current ?? Boolean(active)))}
        className="btn-row-spring -mx-1.5 flex w-fit items-center gap-1.5 rounded-control px-1.5 py-1 text-[14.5px] text-ink-2 hover:bg-hover"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200" style={{ transform: open ? "rotate(0deg)" : "rotate(-90deg)" }} aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span className="tabular-nums">{header ?? `${steps.length} ${steps.length === 1 ? "acción" : "acciones"}`}</span>
      </button>

      <div className="grid transition-[grid-template-rows,opacity] duration-300" style={{ gridTemplateRows: open ? "1fr" : "0fr", opacity: open ? 1 : 0 }}>
        <div className="overflow-hidden px-0 pb-1">
          <div className="mt-1 flex flex-col gap-1">
            {steps.map((row, index) => {
              const key = `${index}-${row.label}-${row.chip}`;
              const rowOpen = openRows.has(key);
              return (
                <div key={key}>
                  <button
                    type="button"
                    aria-expanded={rowOpen}
                    onClick={() => toggleRow(key)}
                    className="btn-row-spring group/row flex h-8 w-full min-w-0 items-center gap-2 rounded-control px-1 text-left hover:bg-hover"
                  >
                    <span className="relative flex size-4 shrink-0 items-center justify-center text-ink-3">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill={row.icon === "think" ? "currentColor" : "none"} stroke="currentColor" className={`transition-opacity duration-100 group-hover/row:opacity-0 ${rowOpen ? "opacity-0" : ""}`} aria-hidden="true">
                        {Icons[row.icon] ?? Icons.run}
                      </svg>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={`absolute transition-opacity duration-150 group-hover/row:opacity-100 ${rowOpen ? "opacity-100" : "opacity-0"}`} style={{ transform: rowOpen ? "rotate(0deg)" : "rotate(-90deg)" }} aria-hidden="true">
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </span>
                    <span className="shrink-0 text-[14.5px] font-medium text-ink">{row.label}</span>
                    <span className={`inline-flex h-6 min-w-0 flex-1 items-center truncate rounded-chip bg-field px-2 text-[13.5px] text-ink-2 shadow-hairline ${row.mono ? "font-mono" : ""}`}>
                      {row.chip}
                    </span>
                  </button>
                  <div className="grid transition-[grid-template-rows,opacity] duration-300" style={{ gridTemplateRows: rowOpen ? "1fr" : "0fr", opacity: rowOpen ? 1 : 0 }}>
                    <div className="min-h-0 overflow-hidden">
                      <div className="mt-0.5 mb-1 ml-2 flex max-h-[28rem] flex-col gap-0.5 overflow-y-auto border-l border-line py-0.5 pl-3.5">
                        {row.images && row.images.length > 0 && (
                          <div className="mb-1 flex flex-row flex-wrap gap-1.5">
                            {row.images.map((image, imageIndex) => (
                              <button
                                key={imageIndex}
                                type="button"
                                onClick={() => onPreviewImage?.(image)}
                                aria-label={`Ver imagen de la herramienta ${imageIndex + 1}`}
                                className="overflow-hidden rounded-[6px] border border-line transition-[transform,opacity] duration-150 hover:scale-[1.05] hover:opacity-90 active:scale-[0.94]"
                              >
                                <img
                                  src={`data:${image.mediaType};base64,${image.data}`}
                                  alt={`Imagen de la herramienta ${imageIndex + 1}`}
                                  className="size-16 object-cover"
                                />
                              </button>
                            ))}
                          </div>
                        )}
                        {row.codeBlock && (
                          <div className="my-1">
                            <CodeBlock {...row.codeBlock} />
                          </div>
                        )}
                        {(() => {
                          const visibleDetail = row.codeBlock
                            ? row.detail.filter((line) => !/^Successfully (replaced|wrote)\b/i.test(line.text.trim()))
                            : row.detail;
                          if (visibleDetail.length === 0 && !row.codeBlock && (!row.images || row.images.length === 0)) {
                            return <span className="text-[14px] leading-[1.6] text-ink-3">sin salida</span>;
                          }
                          return visibleDetail.map((line, i) => (
                            <span key={i} className={`whitespace-pre-wrap [overflow-wrap:anywhere] text-[14px] leading-[1.6] ${row.detailMono ? "font-mono" : ""} ${line.tone === "add" ? "text-green" : line.tone === "del" ? "text-red" : "text-ink-2"}`}>
                              {line.text}
                            </span>
                          ));
                        })()}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
