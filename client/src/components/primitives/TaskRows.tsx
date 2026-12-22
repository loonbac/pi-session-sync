"use client";

import { useEffect, useState } from "react";
import BotIcon, { type BotIconState } from "../BotIcon";

/* Roam rail session rows: one line, no lead, name on the left and a
 * fit-content(40%) end cell (meta + status mark), ghost hover/active fill
 * across the full rail width. Working sessions show the three pulsing dots;
 * a failed sequence shows a negative dot; idle has no mark, as in Roam. */

const TICKS = [600, 900, 2400, 1400, 2400, 600];

function useTick(intervals: number[]) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick >= intervals.length - 1) return;
    const t = setTimeout(() => setTick((x) => x + 1), intervals[tick]);
    return () => clearTimeout(t);
  }, [tick, intervals]);
  return tick;
}

function StatusMark({ row, row2 }: { row: TaskRow; row2: "pending" | "failed" | "done" }) {
  if (row.status === "running" || (row.status === "sequence" && row2 === "pending")) {
    return (
      <span className="roam-status" aria-hidden="true">
        <span className="roam-working">
          <span />
          <span />
          <span />
        </span>
      </span>
    );
  }
  if (row.status === "sequence" && row2 === "failed") {
    return (
      <span className="roam-status" aria-hidden="true">
        <span className="roam-dot" />
      </span>
    );
  }
  if (row.status === "attention") {
    return (
      <span className="roam-status" aria-hidden="true">
        <span className="roam-dot roam-dot-info" />
      </span>
    );
  }
  return null;
}

/* One detail line kept for assistive technology (Roam rows show one line). */
export type TaskDetail = { label: string; meta: string };

export type TaskRow = {
  key: string;
  label: string;
  /** End-cell words (model/state); capped to 40% like Roam's time. */
  amount?: string;
  status: "done" | "running" | "sequence" | "attention";
  /** When present, renders the expressive bot-head icon for an open Pi session. */
  botState?: BotIconState;
  /** Per-session color assigned until the session closes. */
  botColor?: string;
  step?: number;
  details: TaskDetail[];
};

export type TaskRowsLabels = {
  completed: string;
  failed: string;
};

const DEFAULT_LABELS: TaskRowsLabels = {
  completed: "Completed",
  failed: "Failed",
};

const TASK_ROWS: TaskRow[] = [
  {
    key: "verify",
    label: "Verified vendor records",
    amount: "12 suppliers",
    status: "done",
    details: [
      { label: "Matched tax and contact IDs", meta: "12/12" },
      { label: "Flagged stale records", meta: "0" },
    ],
  },
  {
    key: "index",
    label: "Build reorder task list",
    amount: "7 SKUs",
    status: "running",
    step: 2,
    details: [
      { label: "Reading POS export", meta: "3 files" },
      { label: "Scoring stockout risk", meta: "68%" },
    ],
  },
  {
    key: "draft",
    label: "Draft supplier emails",
    amount: "2 messages",
    status: "sequence",
    step: 3,
    details: [
      { label: "Cone supplier follow-up", meta: "draft" },
      { label: "Pistachio reorder note", meta: "draft" },
    ],
  },
];

export default function TaskRows({
  rows = TASK_ROWS,
  labels,
  className,
  selectedKey,
  onToggleRow,
}: {
  variant?: string;
  rows?: TaskRow[];
  labels?: Partial<TaskRowsLabels>;
  className?: string;
  selectedKey?: string | null;
  onToggleRow?: (key: string, open: boolean) => void;
}) {
  const tick = useTick(TICKS);
  const row2: "pending" | "failed" | "done" = tick < 3 ? "pending" : tick === 3 ? "failed" : "done";
  const copy = { ...DEFAULT_LABELS, ...labels };

  const pillFor = (row: TaskRow) => {
    if (row.status === "done" || row.status === "running" || row.status === "attention") return null;
    return row2 === "failed" ? (
      <span className="roam-end-text text-red">{copy.failed}</span>
    ) : null;
  };

  return (
    <div className={`flex w-full flex-col${className ? ` ${className}` : ""}`}>
      {rows.map((row) => (
        <button
          key={row.key}
          type="button"
          onClick={() => onToggleRow?.(row.key, true)}
          className={`roam-line roam-session${row.botState ? " has-lead" : ""}${selectedKey === row.key ? " is-selected" : ""}`}
          aria-current={selectedKey === row.key ? "page" : undefined}
        >
          {row.botState && (
            <span className="roam-lead" aria-hidden="true">
              <BotIcon state={row.botState} color={row.botColor} />
            </span>
          )}
          <span className="roam-name">{row.label}</span>
          <span className="roam-end">
            <StatusMark row={row} row2={row2} />
            {pillFor(row)}
            {row.amount && <span className="roam-end-text">{row.amount}</span>}
          </span>
          {row.details && row.details.length > 0 && (
            <span className="sr-only">
              {row.details.map((d) => (
                <span key={d.label}>
                  {d.label}: {d.meta}.{" "}
                </span>
              ))}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
