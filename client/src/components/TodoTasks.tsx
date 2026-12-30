"use client";

import { useState } from "react";

/* The agent's todo list as Task Rows: spinner ring for the task in
 * progress, check badge for done, X for blocked/dropped, expandable detail
 * with the task's note and state. Updates live as the transcript's todo
 * snapshot changes. */

export type TodoStatus = "pending" | "in_progress" | "blocked" | "done" | "dropped";

export interface TodoTask {
  id: number;
  title: string;
  status: TodoStatus;
  note?: string;
}

export function parseTodoStatus(raw: string): TodoStatus {
  if (raw === "done" || raw === "in_progress" || raw === "blocked" || raw === "dropped" || raw === "pending") {
    return raw;
  }
  return "pending";
}

export function todoStatusLabel(status: TodoStatus): string {
  switch (status) {
    case "done":
      return "Hecha";
    case "in_progress":
      return "En curso";
    case "blocked":
      return "Bloqueada";
    case "dropped":
      return "Descartada";
    case "pending":
      return "Pendiente";
  }
}

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}
function XIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" aria-hidden="true">
      <path d="M18 6L6 18M6 6l12 12" />
    </svg>
  );
}

function SpinnerRing({ active, children }: { active?: boolean; children?: React.ReactNode }) {
  const size = 24;
  const stroke = 2;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0" style={active ? { animation: "spin 1.1s linear infinite" } : undefined} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        {active && (
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--ink-3)" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${c * 0.28} ${c * 0.72}`} />
        )}
      </svg>
      <span className="relative text-[11px] font-semibold tabular-nums text-ink">{children}</span>
    </span>
  );
}

function Badge({ tone, children }: { tone: "red" | "green" | "muted"; children: React.ReactNode }) {
  return (
    <span
      className={`flex size-6 shrink-0 items-center justify-center rounded-full text-white ${tone === "red" ? "bg-red" : tone === "green" ? "bg-green" : "bg-ink-3"}`}
      style={{ animation: "pop-in 300ms cubic-bezier(0.23,1,0.32,1) both" }}
    >
      {children}
    </span>
  );
}

export default function TodoTasks({
  tasks,
  defaultOpen = true,
}: {
  tasks: TodoTask[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [openRows, setOpenRows] = useState<Record<number, boolean>>({});
  if (tasks.length === 0) return null;
  const done = tasks.filter((task) => task.status === "done").length;
  const openCount = tasks.filter((task) => task.status !== "done" && task.status !== "dropped").length;

  const badgeFor = (task: TodoTask, index: number) => {
    switch (task.status) {
      case "done":
        return <Badge tone="green"><CheckIcon /></Badge>;
      case "in_progress":
        return <SpinnerRing active>{index + 1}</SpinnerRing>;
      case "blocked":
        return <Badge tone="red"><XIcon /></Badge>;
      case "dropped":
        return <Badge tone="muted"><XIcon /></Badge>;
      case "pending":
        return <SpinnerRing>{index + 1}</SpinnerRing>;
    }
  };

  return (
    <div className="w-full">
      <div className={open ? "mb-1.5 flex items-center gap-2" : "flex items-center gap-2"}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="btn-row-spring -mx-1.5 flex w-fit items-center gap-1.5 rounded-control px-1.5 py-1 text-[13px] text-ink-2 hover:bg-hover"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200" style={{ transform: open ? "rotate(0deg)" : "rotate(-90deg)" }} aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
          <span className="font-medium text-ink">Tareas</span>
          <span className="tabular-nums text-ink-3">{done}/{tasks.length}</span>
          {openCount > 0 && <span className="text-ink-3">· {openCount} abierta{openCount === 1 ? "" : "s"}</span>}
        </button>
      </div>
      <div className="grid transition-[grid-template-rows,opacity] duration-300" style={{ gridTemplateRows: open ? "1fr" : "0fr", opacity: open ? 1 : 0, transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}>
        <div className="overflow-hidden">
        <div className="flex w-full flex-col gap-2">
          {tasks.map((task, index) => {
            const expanded = Boolean(openRows[task.id]);
            const detailText = task.note ? `${todoStatusLabel(task.status)} · ${task.note}` : todoStatusLabel(task.status);
            return (
              <div
                key={task.id}
                className="self-stretch overflow-hidden rounded-[14px] bg-surface shadow-card transition-[border-radius,background-color] duration-300 hover:bg-inset"
                style={{ animation: `fade-up 450ms cubic-bezier(0.23,1,0.32,1) ${index * 60}ms both` }}
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpenRows((current) => ({ ...current, [task.id]: !expanded }))}
                  className="btn-row-spring flex min-h-11 w-full items-center gap-2.5 px-2.5 text-left"
                >
                  <span className="flex size-6 shrink-0 items-center justify-center">{badgeFor(task, index)}</span>
                  <span className={`min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink ${task.status === "done" ? "line-through opacity-60" : ""}`}>{task.title}</span>
                  <span className="shrink-0 text-[12px] text-ink-2 tabular-nums">{todoStatusLabel(task.status)}</span>
                  <span aria-hidden="true" className="-ml-1 flex size-7 shrink-0 items-center justify-center rounded-full text-ink-3">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-300" style={{ transform: expanded ? "rotate(180deg)" : "rotate(0deg)" }}>
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </span>
                </button>
                <div className="grid transition-[grid-template-rows,opacity] duration-300" style={{ gridTemplateRows: expanded ? "1fr" : "0fr", opacity: expanded ? 1 : 0, transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}>
                  <div className="overflow-hidden">
                    <div className="mb-2.5 grid grid-cols-[24px_1fr] gap-2.5 px-2.5">
                      <span aria-hidden="true" className="mx-auto h-full w-px bg-line" />
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] text-ink-2">{detailText}</span>
                          <span className="shrink-0 font-mono text-[12px] text-ink-3 tabular-nums">#{task.id}</span>
                        </div>
                      </div>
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
