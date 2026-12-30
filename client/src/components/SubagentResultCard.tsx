import { useMemo, useState } from "react";
import { renderMarkdown } from "../lib/markdown";

export type SubagentOutcome = "finished" | "failed" | "cancelled" | "timed_out" | "other";

export interface SubagentResultNote {
  agent: string;
  taskId: string;
  label: string;
  outcome: SubagentOutcome;
  verdict?: string;
  body: string;
}

const HEADER_RE = /^Subagent\s+([^\s(]+)\s+\(task\s+([^,)]+),\s*"([^"]+)"\)\s+([^\n.]+)\.?/;
const VERDICT_RE = /^Verdict:\s*([A-Z_]+)/m;

function normalizeOutcome(raw: string): SubagentOutcome {
  const lower = raw.trim().toLowerCase();
  if (lower === "finished" || lower === "completed") return "finished";
  if (lower === "failed" || lower === "errored") return "failed";
  if (lower === "cancelled" || lower === "canceled") return "cancelled";
  if (lower === "timed out" || lower === "timed_out") return "timed_out";
  return "other";
}

/**
 * Parses Pi/RDD subagent completion notes (`Subagent <agent> (task <id>, "<label>") <status>.`).
 * Returns null for ordinary system notes so they keep their plain rendering.
 */
export function parseSubagentResultNote(text: string): SubagentResultNote | null {
  const trimmed = text.trim();
  const match = HEADER_RE.exec(trimmed);
  if (!match) return null;

  const [, agent, taskId, label, rawOutcome] = match;
  const body = trimmed.slice(match[0].length).trim();
  const verdictMatch = VERDICT_RE.exec(body);

  return {
    agent,
    taskId: taskId.trim(),
    label,
    outcome: normalizeOutcome(rawOutcome),
    ...(verdictMatch ? { verdict: verdictMatch[1] } : {}),
    body
  };
}

function badgeTone(outcome: SubagentOutcome, verdict?: string): { text: string; className: string } {
  if (verdict) {
    if (verdict === "PASS" || verdict === "APPROVED") {
      return { text: verdict, className: "bg-green-tint text-green" };
    }
    if (verdict === "FAIL" || verdict === "REJECTED" || verdict === "BLOCKED") {
      return { text: verdict, className: "bg-red-tint text-red" };
    }
    return { text: verdict, className: "bg-field text-ink-2" };
  }
  switch (outcome) {
    case "finished":
      return { text: "Completado", className: "bg-green-tint text-green" };
    case "failed":
      return { text: "Falló", className: "bg-red-tint text-red" };
    case "cancelled":
      return { text: "Cancelado", className: "bg-field text-ink-3" };
    case "timed_out":
      return { text: "Tiempo agotado", className: "bg-red-tint text-red" };
    case "other":
      return { text: "Subagente", className: "bg-field text-ink-2" };
  }
}

export default function SubagentResultCard({ result }: { result: SubagentResultNote }) {
  const [open, setOpen] = useState(false);
  const badge = badgeTone(result.outcome, result.verdict);
  const html = useMemo(() => (result.body ? renderMarkdown(result.body) : ""), [result.body]);

  return (
    <div className="min-w-0 w-full max-w-full overflow-hidden rounded-[12px] border border-line bg-surface shadow-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="btn-row-spring flex w-full min-w-0 items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-hover"
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0 text-ink-3 transition-transform duration-200"
          style={{ transform: open ? "rotate(0deg)" : "rotate(-90deg)" }}
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span className="shrink-0 rounded-[5px] bg-field px-1.5 py-0.5 font-mono text-[11.5px] text-ink-2">
          {result.agent}
        </span>
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">
          {result.label}
        </span>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tracking-[0.02em] ${badge.className}`}>
          {badge.text}
        </span>
      </button>

      <div className="grid transition-[grid-template-rows,opacity] duration-300" style={{ gridTemplateRows: open ? "1fr" : "0fr", opacity: open ? 1 : 0, transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}>
        <div className="overflow-hidden">
        <div className="border-t border-line px-4 py-3">
          <div className="mb-2 flex items-center gap-2 font-mono text-[11.5px] text-ink-3">
            <span>task {result.taskId}</span>
          </div>
          {html ? (
            <div
              className="max-h-[28rem] overflow-y-auto text-[14px] leading-[1.55] text-ink-2 [overflow-wrap:anywhere] [&_p]:my-1 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:my-1.5 [&_pre]:overflow-x-auto [&_pre]:rounded-[6px] [&_pre]:bg-field [&_pre]:p-2 [&_pre]:text-[12.5px] [&_code]:rounded-[4px] [&_code]:bg-field [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12.5px] [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_strong]:font-semibold [&_strong]:text-ink"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <p className="text-[13.5px] text-ink-3">Sin detalles adicionales.</p>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}
