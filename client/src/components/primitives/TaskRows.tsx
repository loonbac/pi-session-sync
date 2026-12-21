"use client";

import { useEffect, useState } from "react";

/* Roam rail rows: flat, full-width, ghost hover/active fill, no card
 * shadow. A session's status mark is green when done, red when the sequence
 * failed, or three pulsing neutral dots while working; the sequence still
 * advances on the retained tick schedule (pending -> failed -> done). */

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
      <span className="flex size-4 shrink-0 items-center justify-center gap-[2px]" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-1 rounded-full bg-ink-3"
            style={{ animation: "pulse-dot 1.2s ease-in-out infinite", animationDelay: `${i * 0.2}s` }}
          />
        ))}
      </span>
    );
  }
  const tone = row.status === "done" || row2 === "done" ? "bg-green" : "bg-red";
  return (
    <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
      <span className={`size-2 rounded-full ${tone}`} />
    </span>
  );
}

/* One detail line shown inline in the row. */
export type TaskDetail = { label: string; meta: string };

export type TaskRow = {
  key: string;
  label: string;
  /** Columna opcional del primitivo: la app no la usa porque el modelo ya
   * viaja en `details`, y repetirlo en la cabecera cortaba el título. */
  amount?: string;
  status: "done" | "running" | "sequence";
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
  onToggleRow,
}: {
  variant?: string;
  rows?: TaskRow[];
  labels?: Partial<TaskRowsLabels>;
  className?: string;
  onToggleRow?: (key: string, open: boolean) => void;
}) {
  const tick = useTick(TICKS);
  const row2: "pending" | "failed" | "done" = tick < 3 ? "pending" : tick === 3 ? "failed" : "done";
  const copy = { ...DEFAULT_LABELS, ...labels };

  const pillFor = (row: TaskRow) => {
    if (row.status === "done")
      return (
        <span className="inline-flex h-5 items-center rounded-full bg-green-tint px-2 text-[11px] font-medium text-green">
          {copy.completed}
        </span>
      );
    if (row.status === "running") return null;
    return row2 === "failed" ? (
      <span className="inline-flex h-5 items-center rounded-full bg-red-tint px-2 text-[11px] font-medium text-red">
        {copy.failed}
      </span>
    ) : row2 === "done" ? (
      <span className="inline-flex h-5 items-center rounded-full bg-green-tint px-2 text-[11px] font-medium text-green">
        {copy.completed}
      </span>
    ) : null;
  };

  return (
    <div className={`flex w-full flex-col divide-y divide-line${className ? ` ${className}` : ""}`}>
      {rows.map((row) => (
        <button
          key={row.key}
          type="button"
          onClick={() => onToggleRow?.(row.key, true)}
          className="flex min-h-[44px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-hover active:bg-inset sm:px-8"
        >
          <StatusMark row={row} row2={row2} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-[14px] font-medium text-ink">
                {row.label}
              </span>
              {(row.amount || pillFor(row)) && (
                <div className="flex max-w-[40%] shrink-0 items-center gap-1.5">
                  {row.amount && (
                    <span className="truncate text-[12px] text-ink-3 tabular-nums">{row.amount}</span>
                  )}
                  {pillFor(row)}
                </div>
              )}
            </div>
            {row.details && row.details.length > 0 && (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-ink-3 tabular-nums">
                {row.details.map((d) => (
                  <span key={d.label} className="truncate">
                    <span className="text-ink-3">{d.label}: </span>
                    <span className="font-mono text-ink-2">{d.meta}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="shrink-0 text-ink-3"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
      ))}
    </div>
  );
}
