"use client";

import { useEffect, useState } from "react";
import BotIcon, { type BotIconState } from "../BotIcon";
import type { SubagentTreeNode } from "../../lib/subagent-tree";

/* Roam rail session rows: one line, no lead, name on the left and a
 * fit-content(40%) end cell (meta + status mark), ghost hover/active fill
 * across the full rail width. Working sessions show the three pulsing dots;
 * a failed sequence shows a negative dot; idle has no mark, as in Roam.
 * Subagent rows draw a VS Code Git Graph-style connector instead: the
 * parent keeps its bot lead plus a trunk stub, and the child swaps the bot
 * lead for a full-height SVG gutter (stretched trunk + Bézier branch into
 * a crisp commit node). */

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
  /** True only for sessions controlled by the web daemon (closable from the UI). */
  closable?: boolean;
  /** Subagent git-graph role: absent or standalone renders the plain row. */
  tree?: SubagentTreeNode;
  /** Host label to show subtly when the session is remote or multiple hosts are active. */
  host?: string;
  step?: number;
  details: TaskDetail[];
};

/**
 * Whether a session deserves a visible host badge: only when its host is
 * non-empty and either differs from the known daemon host or more than one
 * distinct host is live among the sessions.
 */
export function resolveHostBadge(
  host?: string,
  daemonHost?: string,
  liveHosts: ReadonlyArray<string | undefined> = []
): string | undefined {
  const label = host?.trim();
  if (!label) return undefined;
  const local = daemonHost?.trim() || undefined;
  if (local && label !== local) return label;
  const distinct = new Set<string>();
  for (const candidate of liveHosts) {
    const normalized = candidate?.trim();
    if (normalized) distinct.add(normalized);
  }
  return distinct.size > 1 ? label : undefined;
}

type ChildTree = Extract<SubagentTreeNode, { kind: "child" }>;

/** Git-graph lead for a parent row: bot icon plus a 2px trunk stub that
 * runs from the icon's bottom edge to the row's bottom, where the first
 * child's gutter trunk continues with zero vertical gap. */
function ParentTrunkLead({ row, trunkColor }: { row: TaskRow; trunkColor: string }) {
  return (
    <span className="roam-lead" aria-hidden="true">
      <BotIcon state={row.botState ?? "idle"} color={row.botColor} />
      <span className="roam-git-trunk" style={{ background: trunkColor }} />
    </span>
  );
}

/** Git-graph lead for a child row: full-height SVG gutter with the parent
 * trunk (stretched, preserveAspectRatio none) plus a fixed 36px overlay so
 * the branch curve's commit node stays crisp at any row height. */
function ChildGutterLead({ tree, running }: { tree: ChildTree; running: boolean }) {
  return (
    <span className="roam-git-lead" aria-hidden="true">
      <svg
        className="roam-git-gutter"
        width="28"
        height="100%"
        viewBox="0 0 28 36"
        preserveAspectRatio="none"
        focusable="false"
      >
        <line
          x1="10"
          y1="0"
          x2="10"
          y2="36"
          stroke={tree.parentColor}
          strokeWidth="2"
        />
        <path
          d="M 10 4 C 10 18, 22 10, 22 18"
          stroke={tree.branchColor}
          strokeWidth="2"
          fill="none"
          strokeLinecap="round"
        />
      </svg>
      <svg className="roam-git-node" width="28" height="36" viewBox="0 0 28 36" focusable="false">
        <circle cx="22" cy="18" r="4.2" fill={tree.branchColor} />
        {running && (
          <circle cx="22" cy="18" r="6.8" fill="none" stroke={tree.branchColor} strokeWidth="1.2" opacity="0.4" />
        )}
      </svg>
    </span>
  );
}

/** Lead slot per git-graph role: absent/standalone keeps the exact plain
 * row (bot lead when there is one); parent adds the trunk; child replaces
 * the bot lead with the gutter. Exhaustive on purpose — adding a tree kind
 * must fail the build here. */
function leadFor(row: TaskRow) {
  const botLead = row.botState ? (
    <span className="roam-lead" aria-hidden="true">
      <BotIcon state={row.botState} color={row.botColor} />
    </span>
  ) : null;
  const tree = row.tree;
  if (!tree) return botLead;
  switch (tree.kind) {
    case "standalone":
      return botLead;
    case "parent":
      return <ParentTrunkLead row={row} trunkColor={tree.trunkColor} />;
    case "child":
      return <ChildGutterLead tree={tree} running={row.status === "running"} />;
  }
}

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
  onCloseRow,
}: {
  variant?: string;
  rows?: TaskRow[];
  labels?: Partial<TaskRowsLabels>;
  className?: string;
  selectedKey?: string | null;
  onToggleRow?: (key: string, open: boolean) => void;
  onCloseRow?: (key: string) => void;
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
      {rows.map((row) => {
        const showClose = Boolean(row.closable && onCloseRow);
        const tree = row.tree;
        const isChildRow = tree?.kind === "child";
        const isParentRow = tree?.kind === "parent";
        const isSelected = selectedKey === row.key;
        const button = (
          <button
            key={showClose ? undefined : row.key}
            type="button"
            onClick={() => onToggleRow?.(row.key, true)}
            className={`roam-line roam-session${row.botState || isChildRow ? " has-lead" : ""}${isParentRow ? " roam-session-parent" : ""}${isChildRow ? " roam-session-child" : ""}${isSelected ? " is-selected" : ""}${showClose ? " flex-1 min-w-0 pr-1" : ""}`}
            aria-current={isSelected ? "page" : undefined}
          >
            {leadFor(row)}
            <span className="roam-name">{row.label}</span>
            <span className="roam-end">
              <StatusMark row={row} row2={row2} />
              {pillFor(row)}
              {row.host && <span className="roam-host-badge">{row.host}</span>}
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
        );
        if (!showClose) return button;
        return (
          <div
            key={row.key}
            className={`roam-session-row flex w-full items-center pr-1${isSelected ? " is-selected" : ""}`}
          >
            {button}
            <button
              type="button"
              onClick={() => onCloseRow?.(row.key)}
              aria-label={`Cerrar sesión ${row.label}`}
              title="Cerrar sesión"
              className="btn-spring inline-flex size-11 sm:size-8 shrink-0 items-center justify-center rounded-[6px] text-ink-3 hover:bg-hover hover:text-ink"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}
