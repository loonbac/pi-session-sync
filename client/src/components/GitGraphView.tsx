"use client";

import { useMemo, useState } from "react";
import {
  buildGitGraphLayout,
  classifyGitRef,
  laneColor,
  type GitGraphRow
} from "../lib/git-graph";
import { formatGitRelativeTime, type GitCommitEntry } from "../lib/workspace-git";

const LANE_GAP = 16;
const RAIL_PAD_X = 12;
const NODE_CY = 20;
const CURVE_BOTTOM_Y = 44;

function laneX(lane: number): number {
  return RAIL_PAD_X + lane * LANE_GAP;
}

function incomingPath(fromLane: number, toLane: number): string {
  const x1 = laneX(fromLane);
  const x2 = laneX(toLane);
  if (x1 === x2) return `M ${x1} 0 L ${x2} ${NODE_CY}`;
  const midY = Math.round(NODE_CY * 0.55);
  return `M ${x1} 0 C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${NODE_CY}`;
}

function outgoingPath(fromLane: number, toLane: number): string {
  const x1 = laneX(fromLane);
  const x2 = laneX(toLane);
  if (x1 === x2) return "";
  const midY = Math.round((NODE_CY + CURVE_BOTTOM_Y) / 2);
  return `M ${x1} ${NODE_CY} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${CURVE_BOTTOM_Y}`;
}

/**
 * Vista de grafo DAG de Git: carriles coloreados por rama, curvas Bezier en
 * bifurcaciones y merges, badges de refs sobre cada nodo y detalle expandible.
 */
export default function GitGraphView({
  commits,
  headOid,
  remoteNames = []
}: {
  commits: readonly GitCommitEntry[];
  headOid: string | null;
  remoteNames?: readonly string[];
}) {
  const [query, setQuery] = useState("");
  const [expandedOid, setExpandedOid] = useState<string | null>(null);
  const remoteSet = useMemo(
    () => new Set(remoteNames.length > 0 ? remoteNames : ["origin", "upstream"]),
    [remoteNames]
  );

  const visibleCommits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commits;
    return commits.filter(
      (commit) =>
        commit.subject.toLowerCase().includes(q) ||
        commit.oid.toLowerCase().includes(q) ||
        commit.author.toLowerCase().includes(q) ||
        commit.refs.some((ref) => ref.toLowerCase().includes(q))
    );
  }, [commits, query]);

  const layout = useMemo(
    () => buildGitGraphLayout(visibleCommits, headOid),
    [visibleCommits, headOid]
  );

  const railWidth = Math.max(28, RAIL_PAD_X * 2 + Math.max(0, layout.maxLanes - 1) * LANE_GAP);

  if (commits.length === 0) {
    return (
      <p className="rounded-control border border-line bg-surface px-3 py-4 text-center text-[13px] text-ink-3">
        Sin commits registrados en este repositorio todavía.
      </p>
    );
  }

  return (
    <div role="tabpanel" aria-label="Grafo de git" className="flex flex-col gap-3">
      {commits.length > 6 && (
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filtrar grafo por rama, commit, SHA o autor…"
          aria-label="Filtrar grafo de commits"
          className="w-full rounded-control border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-ink-3 focus:border-line-strong focus:outline-none"
        />
      )}

      {layout.rows.length === 0 ? (
        <p className="rounded-control border border-line bg-surface px-3 py-3 text-[13px] text-ink-3">
          Ningún commit coincide con «{query.trim()}».
        </p>
      ) : (
        <div className="overflow-x-auto rounded-control border border-line bg-canvas">
          <ol className="flex flex-col divide-y divide-line/60">
            {layout.rows.map((row) => (
              <GraphCommitRow
                key={row.commit.oid}
                row={row}
                railWidth={railWidth}
                remoteSet={remoteSet}
                expanded={expandedOid === row.commit.oid}
                onToggle={() =>
                  setExpandedOid((current) => (current === row.commit.oid ? null : row.commit.oid))
                }
              />
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

function GraphCommitRow({
  row,
  railWidth,
  remoteSet,
  expanded,
  onToggle
}: {
  row: GitGraphRow;
  railWidth: number;
  remoteSet: ReadonlySet<string>;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { commit, lane, colorIndex, isHead, isMerge, passThrough, incoming, outgoing } = row;
  const nodeColor = laneColor(colorIndex);
  const cx = laneX(lane);
  const refs = commit.refs.map((raw) => classifyGitRef(raw, remoteSet));

  return (
    <li className={isHead ? "bg-surface/80" : undefined}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-stretch text-left transition-colors hover:bg-hover"
      >
        {/* SVG DAG rail — pixel coordinates keep circles crisp at any row height */}
        <div className="relative shrink-0 self-stretch" style={{ width: railWidth }}>
          <svg
            width={railWidth}
            className="pointer-events-none absolute inset-0 block h-full w-full overflow-visible"
            aria-hidden="true"
          >
            {/* Pass-through rails */}
            {passThrough.map((rail) => {
              const x = laneX(rail.lane);
              return (
                <line
                  key={`pt-${rail.lane}`}
                  x1={x}
                  y1="0"
                  x2={x}
                  y2="100%"
                  stroke={laneColor(rail.colorIndex)}
                  strokeWidth="2"
                  strokeOpacity="0.82"
                />
              );
            })}

            {/* Incoming rails / merge-ins from top */}
            {incoming.map((edge, idx) => (
              <path
                key={`in-${idx}-${edge.fromLane}-${edge.toLane}`}
                d={incomingPath(edge.fromLane, edge.toLane)}
                fill="none"
                stroke={laneColor(edge.colorIndex)}
                strokeWidth="2"
                strokeOpacity="0.88"
              />
            ))}

            {/* Outgoing rails / branch splits / merges to bottom */}
            {outgoing.map((edge, idx) => {
              const stroke = laneColor(edge.colorIndex);
              if (edge.fromLane === edge.toLane) {
                const x = laneX(edge.fromLane);
                return (
                  <line
                    key={`out-${idx}-${edge.fromLane}`}
                    x1={x}
                    y1={NODE_CY}
                    x2={x}
                    y2="100%"
                    stroke={stroke}
                    strokeWidth="2"
                    strokeOpacity="0.88"
                  />
                );
              }
              const targetX = laneX(edge.toLane);
              return (
                <g key={`out-${idx}-${edge.fromLane}-${edge.toLane}`}>
                  <path
                    d={outgoingPath(edge.fromLane, edge.toLane)}
                    fill="none"
                    stroke={stroke}
                    strokeWidth="2"
                    strokeOpacity="0.88"
                  />
                  <line
                    x1={targetX}
                    y1={CURVE_BOTTOM_Y}
                    x2={targetX}
                    y2="100%"
                    stroke={stroke}
                    strokeWidth="2"
                    strokeOpacity="0.88"
                  />
                </g>
              );
            })}

            {/* Commit node */}
            {isHead ? (
              <g>
                <circle
                  cx={cx}
                  cy={NODE_CY}
                  r="6"
                  fill="var(--canvas)"
                  stroke={nodeColor}
                  strokeWidth="2.25"
                />
                <circle cx={cx} cy={NODE_CY} r="2.75" fill={nodeColor} />
              </g>
            ) : isMerge ? (
              <circle
                cx={cx}
                cy={NODE_CY}
                r="4.75"
                fill="var(--canvas)"
                stroke={nodeColor}
                strokeWidth="2.25"
              />
            ) : (
              <circle
                cx={cx}
                cy={NODE_CY}
                r="4"
                fill={nodeColor}
                stroke="var(--canvas)"
                strokeWidth="1.5"
              />
            )}
          </svg>
        </div>

        {/* Commit content */}
        <div className="min-w-0 flex-1 py-2 pr-3 pl-1">
          {refs.length > 0 && (
            <div className="mb-1 flex flex-wrap items-center gap-1">
              {refs.map((ref) => {
                const pillClass =
                  ref.kind === "head"
                    ? "bg-accent-tint text-accent-ink border border-accent/30"
                    : ref.kind === "tag"
                      ? "bg-orange-tint text-orange border border-orange/25"
                      : ref.kind === "local"
                        ? "bg-surface text-ink border border-line"
                        : "bg-field text-ink-2 border border-transparent";
                return (
                  <span
                    key={ref.raw}
                    className={`inline-flex max-w-full items-center gap-1 rounded-[3px] px-1.5 py-0.5 font-mono text-[10.5px] font-medium leading-tight ${pillClass}`}
                  >
                    {(ref.kind === "head" || ref.kind === "local") && (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: nodeColor }}
                      />
                    )}
                    <span className="truncate">{ref.label}</span>
                  </span>
                );
              })}
            </div>
          )}

          <p className="truncate text-[13px] font-medium leading-snug text-ink">
            {commit.subject || "(sin mensaje)"}
          </p>

          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-3">
            <span className="font-mono tabular-nums text-ink-2">{commit.oid}</span>
            {isMerge && (
              <span className="rounded-[3px] bg-field px-1 py-0.5 font-mono text-[10px] text-ink-2">
                merge
              </span>
            )}
            {commit.author && <span className="truncate">{commit.author}</span>}
            {commit.committedAt > 0 && (
              <span className="ml-auto shrink-0 tabular-nums">
                {formatGitRelativeTime(commit.committedAt)}
              </span>
            )}
          </div>

          {expanded && (
            <div className="mt-2 rounded-control border border-line bg-surface px-2.5 py-2 text-[11.5px] text-ink-2">
              <p className="whitespace-pre-wrap break-words font-medium text-ink">
                {commit.subject || "(sin mensaje)"}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-ink-3">
                <span>commit {commit.oid}</span>
                {commit.parents.length > 0 && (
                  <span>
                    {commit.parents.length === 1 ? "padre" : "padres"}{" "}
                    {commit.parents.join(" · ")}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </button>
    </li>
  );
}
